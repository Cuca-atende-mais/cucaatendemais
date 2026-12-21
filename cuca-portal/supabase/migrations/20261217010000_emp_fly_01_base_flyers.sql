-- S-EMP-FLY-01: base do gerador de flyers de vagas e seleções (Empregabilidade).
--
-- O que esta migration cria (tudo novo e aditivo; nada existente é alterado):
--   1. tabelas `empregabilidade_flyers` (o flyer) e `empregabilidade_flyer_eventos` (registro de ações, só inserção);
--   2. funções de apoio: dono da vaga (D22), nome do autor, carga com trava e alerta de teto (D21);
--   3. RLS das duas tabelas (permissão `epm_flyer_*` + dono da vaga);
--   4. bucket privado `empregabilidade-flyers` (PNG/JPEG, 5 MB) e policies de storage;
--   5. 4 chaves em `system_config` (número, limite diário, modelo, teto dos ajustes);
--   6. funções de escrita: cada ação e o seu evento na mesma transação (D8).
--
-- Regras do épico EMP-FLY que moldam o código:
--   - toda checagem usa `has_permission(<id>, 'read')`: o catálogo é ACAO_UNICA (`can_read`);
--   - Developer faz tudo (`has_permission` e `emp_flyer_dono_da_vaga` passam por `is_developer()`);
--   - D22: quem não é Developer só mexe em flyer de vaga que ele liberou (`vagas.liberada_por_usuario`);
--   - D21: os ajustes de cada flyer somam no máximo `empregabilidade_flyer_limite_ajustes_usd` (0,10);
--     ao passar, o texto anterior fica e o Developer recebe UM alerta (`alertas_sistema` → e-mail).
--
-- `vaga_id` usa ON DELETE CASCADE, como `candidaturas`, `vagas_feedback_tokens` e `feedback_solicitacoes`:
-- a exclusão de vaga do portal (`api/empregabilidade/vagas/[id]`) apaga a vaga direto, e uma FK sem
-- cascade passaria a falhar para toda vaga com flyer.
--
-- Idempotente: `if not exists`, `create or replace`, `drop policy if exists`, `on conflict do nothing`.

-- ─── 1. Tabelas ──────────────────────────────────────────────────────────────

create table if not exists public.empregabilidade_flyers (
    id                   uuid primary key default gen_random_uuid(),
    vaga_id              uuid not null references public.vagas(id) on delete cascade,
    status               text not null default 'rascunho' check (status in ('rascunho', 'final')),
    conteudo             jsonb not null check (jsonb_typeof(conteudo) = 'object'),
    pedido_ia            text,
    logo_path            text,
    arquivos             jsonb,
    dados_vaga           jsonb,
    custo_ajustes_usd    numeric not null default 0 check (custo_ajustes_usd >= 0),
    limite_alertado_em   timestamptz,
    criado_por           uuid not null,
    criado_por_nome      text not null,
    criado_em            timestamptz not null default now(),
    atualizado_por       uuid,
    atualizado_por_nome  text,
    atualizado_em        timestamptz not null default now(),
    finalizado_por       uuid,
    finalizado_por_nome  text,
    finalizado_em        timestamptz,
    excluido_por         uuid,
    excluido_por_nome    text,
    excluido_em          timestamptz
);

comment on table public.empregabilidade_flyers is
    'S-EMP-FLY-01: flyers de vagas e seleções. Escrita só pelas funções emp_flyer_*; exclusão lógica (excluido_em).';
comment on column public.empregabilidade_flyers.conteudo is
    'Copy escrita pela IA (formato definido na S-EMP-FLY-02). O banco só exige objeto JSON.';
comment on column public.empregabilidade_flyers.custo_ajustes_usd is
    'D21: soma do custo (US$) de todas as chamadas de ajuste à IA deste flyer, inclusive as que falharam.';
comment on column public.empregabilidade_flyers.limite_alertado_em is
    'D21: quando o alerta de teto foi mandado ao Developer. Garante um alerta por flyer.';

create index if not exists empregabilidade_flyers_vaga_idx
    on public.empregabilidade_flyers (vaga_id);
create index if not exists empregabilidade_flyers_lista_idx
    on public.empregabilidade_flyers (excluido_em, criado_em desc);

create table if not exists public.empregabilidade_flyer_eventos (
    id            uuid primary key default gen_random_uuid(),
    flyer_id      uuid not null references public.empregabilidade_flyers(id) on delete cascade,
    acao          text not null check (acao in (
                      'criar', 'ajustar_ia', 'limite_ajustes', 'enviar_logo', 'remover_logo',
                      'gerar_final', 'exportar', 'excluir')),
    usuario_id    uuid not null,
    usuario_nome  text not null,
    detalhe       jsonb,
    criado_em     timestamptz not null default now()
);

comment on table public.empregabilidade_flyer_eventos is
    'S-EMP-FLY-01 (D8): registro de ações dos flyers. Só inserção, feita pelas funções emp_flyer_*.';

create index if not exists empregabilidade_flyer_eventos_flyer_idx
    on public.empregabilidade_flyer_eventos (flyer_id, criado_em);
create index if not exists empregabilidade_flyer_eventos_usuario_idx
    on public.empregabilidade_flyer_eventos (usuario_id, acao, criado_em);

-- ─── 2. Funções de apoio ─────────────────────────────────────────────────────

-- D22: dono da vaga = Developer ou quem fez a primeira liberação (`liberada_por_usuario`).
-- security definer porque a RLS de `vagas` esconde a vaga de quem é de outra unidade.
create or replace function public.emp_flyer_dono_da_vaga(p_vaga_id uuid)
returns boolean
language sql
stable
security definer
set search_path = public, pg_temp
as $$
    select public.is_developer()
        or (auth.uid() is not null and exists (
                select 1 from public.vagas v
                where v.id = p_vaga_id and v.liberada_por_usuario = auth.uid()));
$$;

create or replace function public.emp_flyer_dono_do_flyer(p_flyer_id uuid)
returns boolean
language sql
stable
security definer
set search_path = public, pg_temp
as $$
    select exists (
        select 1 from public.empregabilidade_flyers f
        where f.id = p_flyer_id and public.emp_flyer_dono_da_vaga(f.vaga_id));
$$;

-- Storage: o primeiro segmento do caminho é o id do flyer (`{flyer_id}/logo/...`, `{flyer_id}/final/...`).
-- A conversão para uuid só acontece depois de conferir o formato, para caminho estranho não dar erro.
create or replace function public.emp_flyer_dono_do_caminho(p_nome text)
returns boolean
language plpgsql
stable
security definer
set search_path = public, pg_temp
as $$
declare
    v_seg text := split_part(coalesce(p_nome, ''), '/', 1);
begin
    if v_seg !~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' then
        return false;
    end if;
    return public.emp_flyer_dono_do_flyer(v_seg::uuid);
end;
$$;

-- Nome de quem age: nome do colaborador ou, sem cadastro (ex.: conta do sócio), o e-mail do login.
-- Mesma regra de `emp_vagas_liberado_por`. Interna: nenhuma rota manda o nome.
create or replace function public.emp_flyer_nome_autor()
returns text
language sql
stable
security definer
set search_path = public, pg_temp
as $$
    select coalesce(
        (select nullif(btrim(c.nome_completo), '') from public.colaboradores c
          where c.user_id = auth.uid() and nullif(btrim(c.nome_completo), '') is not null
          limit 1),
        (select nullif(btrim(u.email::text), '') from auth.users u where u.id = auth.uid()),
        'Usuário sem nome');
$$;

-- D21: teto dos ajustes. Valor inválido ou ausente na configuração → 0,10.
create or replace function public.emp_flyer__limite_ajustes()
returns numeric
language sql
stable
security definer
set search_path = public, pg_temp
as $$
    select coalesce(
        (select btrim(valor)::numeric from public.system_config
          where chave = 'empregabilidade_flyer_limite_ajustes_usd'
            and btrim(valor) ~ '^[0-9]+(\.[0-9]+)?$'),
        0.10);
$$;

-- Carrega o flyer com trava, conferindo login, permissão (qualquer uma da lista), dono da vaga e exclusão.
-- Flyer inexistente, excluído ou de vaga de outro dono dão o mesmo erro, para não revelar que existe.
create or replace function public.emp_flyer__carregar(p_flyer_id uuid, p_permissoes text[])
returns public.empregabilidade_flyers
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
    v_flyer public.empregabilidade_flyers;
begin
    if auth.uid() is null then
        raise exception 'nao_autenticado' using errcode = '42501';
    end if;
    if not exists (select 1 from unnest(p_permissoes) p where public.has_permission(p, 'read')) then
        raise exception 'sem_permissao' using errcode = '42501';
    end if;
    select * into v_flyer from public.empregabilidade_flyers where id = p_flyer_id for update;
    if not found or v_flyer.excluido_em is not null or not public.emp_flyer_dono_da_vaga(v_flyer.vaga_id) then
        raise exception 'flyer_nao_encontrado' using errcode = 'P0002';
    end if;
    return v_flyer;
end;
$$;

-- D21: um alerta por flyer quando o teto é ultrapassado (o gatilho da central manda o e-mail).
create or replace function public.emp_flyer__alertar_limite(p_flyer_id uuid, p_custo_total numeric, p_nome text)
returns void
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
    v_numero integer;
    v_titulo text;
begin
    update public.empregabilidade_flyers
       set limite_alertado_em = now()
     where id = p_flyer_id and limite_alertado_em is null;
    if not found then
        return;
    end if;
    select v.numero_vaga, v.titulo into v_numero, v_titulo
      from public.empregabilidade_flyers f join public.vagas v on v.id = f.vaga_id
     where f.id = p_flyer_id;
    insert into public.alertas_sistema (origem, tipo, severidade, titulo, detalhe, acao_sugerida, referencia_id)
    values (
        'empregabilidade_flyer',
        'flyer_limite_ajustes',
        'atencao',
        'Flyer atingiu o limite de ajustes com IA',
        format('Vaga #%s — %s. Pedido por %s. Custo somado dos ajustes: US$ %s (limite US$ %s).',
               coalesce(v_numero::text, '?'), coalesce(v_titulo, '?'), coalesce(p_nome, '?'),
               round(p_custo_total, 4), public.emp_flyer__limite_ajustes()),
        'Conferir os pedidos no histórico do flyer.',
        p_flyer_id);
end;
$$;

-- ─── 3. RLS ──────────────────────────────────────────────────────────────────

alter table public.empregabilidade_flyers enable row level security;
alter table public.empregabilidade_flyer_eventos enable row level security;

revoke all on public.empregabilidade_flyers from anon;
revoke all on public.empregabilidade_flyer_eventos from anon;
-- Nenhum papel do portal apaga linhas (exclusão lógica) nem altera eventos.
revoke delete on public.empregabilidade_flyers from authenticated;
revoke update, delete on public.empregabilidade_flyer_eventos from authenticated;

drop policy if exists emp_flyers_select on public.empregabilidade_flyers;
create policy emp_flyers_select on public.empregabilidade_flyers
    for select to authenticated
    using (public.has_permission('epm_flyer_ver', 'read') and public.emp_flyer_dono_da_vaga(vaga_id));

drop policy if exists emp_flyers_insert on public.empregabilidade_flyers;
create policy emp_flyers_insert on public.empregabilidade_flyers
    for insert to authenticated
    with check (public.has_permission('epm_flyer_criar', 'read') and public.emp_flyer_dono_da_vaga(vaga_id));

drop policy if exists emp_flyers_update on public.empregabilidade_flyers;
create policy emp_flyers_update on public.empregabilidade_flyers
    for update to authenticated
    using ((public.has_permission('epm_flyer_ajustar', 'read')
            or public.has_permission('epm_flyer_finalizar', 'read')
            or public.has_permission('epm_flyer_excluir', 'read'))
           and public.emp_flyer_dono_da_vaga(vaga_id))
    with check ((public.has_permission('epm_flyer_ajustar', 'read')
            or public.has_permission('epm_flyer_finalizar', 'read')
            or public.has_permission('epm_flyer_excluir', 'read'))
           and public.emp_flyer_dono_da_vaga(vaga_id));

drop policy if exists emp_flyer_eventos_select on public.empregabilidade_flyer_eventos;
create policy emp_flyer_eventos_select on public.empregabilidade_flyer_eventos
    for select to authenticated
    using (public.has_permission('epm_flyer_historico_ver', 'read') and public.emp_flyer_dono_do_flyer(flyer_id));

drop policy if exists emp_flyer_eventos_insert on public.empregabilidade_flyer_eventos;
create policy emp_flyer_eventos_insert on public.empregabilidade_flyer_eventos
    for insert to authenticated
    with check ((public.has_permission('epm_flyer_criar', 'read')
            or public.has_permission('epm_flyer_ajustar', 'read')
            or public.has_permission('epm_flyer_finalizar', 'read')
            or public.has_permission('epm_flyer_exportar', 'read')
            or public.has_permission('epm_flyer_excluir', 'read'))
           and public.emp_flyer_dono_do_flyer(flyer_id));

-- ─── 4. Bucket privado e policies de storage ─────────────────────────────────
-- O acesso real passa pelas rotas do portal (client admin depois de `exigirPermissao`);
-- estas policies são a segunda barreira. Anônimo sem acesso (policies só para `authenticated`).

insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
values ('empregabilidade-flyers', 'empregabilidade-flyers', false, 5242880, array['image/png', 'image/jpeg'])
on conflict (id) do nothing;

drop policy if exists emp_flyers_storage_select on storage.objects;
create policy emp_flyers_storage_select on storage.objects
    for select to authenticated
    using (bucket_id = 'empregabilidade-flyers'
           and public.has_permission('epm_flyer_ver', 'read')
           and public.emp_flyer_dono_do_caminho(name));

drop policy if exists emp_flyers_storage_insert on storage.objects;
create policy emp_flyers_storage_insert on storage.objects
    for insert to authenticated
    with check (bucket_id = 'empregabilidade-flyers'
                and (public.has_permission('epm_flyer_ajustar', 'read') or public.has_permission('epm_flyer_finalizar', 'read'))
                and public.emp_flyer_dono_do_caminho(name));

drop policy if exists emp_flyers_storage_update on storage.objects;
create policy emp_flyers_storage_update on storage.objects
    for update to authenticated
    using (bucket_id = 'empregabilidade-flyers'
           and (public.has_permission('epm_flyer_ajustar', 'read') or public.has_permission('epm_flyer_finalizar', 'read'))
           and public.emp_flyer_dono_do_caminho(name))
    with check (bucket_id = 'empregabilidade-flyers'
                and (public.has_permission('epm_flyer_ajustar', 'read') or public.has_permission('epm_flyer_finalizar', 'read'))
                and public.emp_flyer_dono_do_caminho(name));

drop policy if exists emp_flyers_storage_delete on storage.objects;
create policy emp_flyers_storage_delete on storage.objects
    for delete to authenticated
    using (bucket_id = 'empregabilidade-flyers'
           and (public.has_permission('epm_flyer_ajustar', 'read')
                or public.has_permission('epm_flyer_finalizar', 'read')
                or public.has_permission('epm_flyer_excluir', 'read'))
           and public.emp_flyer_dono_do_caminho(name));

-- ─── 5. Configurações ────────────────────────────────────────────────────────

insert into public.system_config (chave, valor, descricao, updated_at) values
    ('empregabilidade_numero_divulgacao', '5585999401057',
     'Flyers do Emprega+: número do WhatsApp do Emprega+ na Meta, impresso na chamada final do flyer (DDI+DDD+número, só dígitos).', now()),
    ('empregabilidade_flyer_ia_limite_diario', '30',
     'Flyers do Emprega+: chamadas à IA por usuário por dia (criação e ajustes somados). Contas Developer sem limite.', now()),
    ('empregabilidade_flyer_modelo', 'gpt-4o-mini',
     'Flyers do Emprega+: modelo da OpenAI usado para escrever e ajustar o texto. Ao trocar, cadastrar o preço em openai_precos_usd_por_milhao.', now()),
    ('empregabilidade_flyer_limite_ajustes_usd', '0.10',
     'Flyers do Emprega+: teto, em dólar, da soma dos ajustes com IA de cada flyer. Ao passar, o texto anterior fica e o Developer é alertado. Contas Developer sem teto.', now())
on conflict (chave) do nothing;

-- ─── 6. Funções de escrita (ação + evento na mesma transação) ────────────────
-- Chamadas pelas rotas com o client da SESSÃO (nunca o admin: com ele, auth.uid() é nulo).
-- Erros: 42501 nao_autenticado/sem_permissao/vaga_de_outro_usuario · P0002 vaga_nao_encontrada/
-- flyer_nao_encontrado · 22023 entrada inválida · 55000 estado (vaga_nao_aberta, flyer_nao_final, flyer_mudou).

create or replace function public.emp_flyer_criar(p_vaga_id uuid, p_conteudo jsonb, p_detalhe jsonb default '{}'::jsonb)
returns public.empregabilidade_flyers
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
    v_uid    uuid := auth.uid();
    v_nome   text;
    v_status text;
    v_flyer  public.empregabilidade_flyers;
begin
    if v_uid is null then
        raise exception 'nao_autenticado' using errcode = '42501';
    end if;
    if not public.has_permission('epm_flyer_criar', 'read') then
        raise exception 'sem_permissao' using errcode = '42501';
    end if;
    select status into v_status from public.vagas where id = p_vaga_id;
    if not found then
        raise exception 'vaga_nao_encontrada' using errcode = 'P0002';
    end if;
    if not public.emp_flyer_dono_da_vaga(p_vaga_id) then
        raise exception 'vaga_de_outro_usuario' using errcode = '42501';
    end if;
    if v_status is distinct from 'aberta' then
        raise exception 'vaga_nao_aberta' using errcode = '55000';
    end if;
    if p_conteudo is null or jsonb_typeof(p_conteudo) <> 'object' or p_conteudo = '{}'::jsonb then
        raise exception 'conteudo_invalido' using errcode = '22023';
    end if;

    v_nome := public.emp_flyer_nome_autor();
    insert into public.empregabilidade_flyers
        (vaga_id, conteudo, criado_por, criado_por_nome, atualizado_por, atualizado_por_nome)
    values (p_vaga_id, p_conteudo, v_uid, v_nome, v_uid, v_nome)
    returning * into v_flyer;

    insert into public.empregabilidade_flyer_eventos (flyer_id, acao, usuario_id, usuario_nome, detalhe)
    values (v_flyer.id, 'criar', v_uid, v_nome, coalesce(p_detalhe, '{}'::jsonb));
    return v_flyer;
end;
$$;

-- D15/D21: troca a copy; acima do teto (quem não é Developer) mantém a copy anterior e alerta.
-- Termina sem erro nos dois casos, para o custo, o evento e o alerta ficarem gravados.
create or replace function public.emp_flyer_ajustar(p_flyer_id uuid, p_conteudo jsonb, p_pedido text, p_custo_usd numeric)
returns jsonb
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
    v_uid    uuid := auth.uid();
    v_nome   text;
    v_flyer  public.empregabilidade_flyers;
    v_total  numeric;
    v_limite numeric;
begin
    v_flyer := public.emp_flyer__carregar(p_flyer_id, array['epm_flyer_ajustar']);
    if p_custo_usd is null or p_custo_usd < 0 then
        raise exception 'custo_invalido' using errcode = '22023';
    end if;
    if p_conteudo is null or jsonb_typeof(p_conteudo) <> 'object' or p_conteudo = '{}'::jsonb then
        raise exception 'conteudo_invalido' using errcode = '22023';
    end if;
    if p_pedido is null or length(btrim(p_pedido)) = 0 or length(p_pedido) > 300 then
        raise exception 'pedido_invalido' using errcode = '22023';
    end if;

    v_nome   := public.emp_flyer_nome_autor();
    v_total  := v_flyer.custo_ajustes_usd + p_custo_usd;
    v_limite := public.emp_flyer__limite_ajustes();

    if not public.is_developer() and v_total > v_limite then
        update public.empregabilidade_flyers set custo_ajustes_usd = v_total where id = p_flyer_id
        returning * into v_flyer;
        insert into public.empregabilidade_flyer_eventos (flyer_id, acao, usuario_id, usuario_nome, detalhe)
        values (p_flyer_id, 'limite_ajustes', v_uid, v_nome,
                jsonb_build_object('pedido', p_pedido, 'custo_usd', p_custo_usd,
                                   'custo_total_usd', v_total, 'limite_usd', v_limite));
        perform public.emp_flyer__alertar_limite(p_flyer_id, v_total, v_nome);
        select * into v_flyer from public.empregabilidade_flyers where id = p_flyer_id;
        return jsonb_build_object('flyer', to_jsonb(v_flyer), 'limite_atingido', true);
    end if;

    -- `v_flyer` ainda é a linha travada antes do update: o conteúdo anterior vai para o evento.
    insert into public.empregabilidade_flyer_eventos (flyer_id, acao, usuario_id, usuario_nome, detalhe)
    values (p_flyer_id, 'ajustar_ia', v_uid, v_nome,
            jsonb_build_object('pedido', p_pedido, 'custo_usd', p_custo_usd,
                               'conteudo_anterior', v_flyer.conteudo));

    update public.empregabilidade_flyers
       set conteudo = p_conteudo,
           pedido_ia = p_pedido,
           status = 'rascunho',
           custo_ajustes_usd = v_total,
           atualizado_por = v_uid,
           atualizado_por_nome = v_nome,
           atualizado_em = now()
     where id = p_flyer_id
    returning * into v_flyer;

    return jsonb_build_object('flyer', to_jsonb(v_flyer), 'limite_atingido', false);
end;
$$;

-- D21: ajuste que falhou (IA fora do ar ou resposta inválida duas vezes) também gastou: soma o custo,
-- sem mudar o conteúdo nem gravar evento. Passando do teto (quem não é Developer), alerta.
create or replace function public.emp_flyer_somar_custo_ajuste(p_flyer_id uuid, p_custo_usd numeric)
returns public.empregabilidade_flyers
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
    v_flyer public.empregabilidade_flyers;
begin
    v_flyer := public.emp_flyer__carregar(p_flyer_id, array['epm_flyer_ajustar']);
    if p_custo_usd is null or p_custo_usd < 0 then
        raise exception 'custo_invalido' using errcode = '22023';
    end if;
    update public.empregabilidade_flyers
       set custo_ajustes_usd = custo_ajustes_usd + p_custo_usd
     where id = p_flyer_id
    returning * into v_flyer;
    if not public.is_developer() and v_flyer.custo_ajustes_usd > public.emp_flyer__limite_ajustes() then
        perform public.emp_flyer__alertar_limite(p_flyer_id, v_flyer.custo_ajustes_usd, public.emp_flyer_nome_autor());
        select * into v_flyer from public.empregabilidade_flyers where id = p_flyer_id;
    end if;
    return v_flyer;
end;
$$;

-- D21: o modelo configurado não está na tabela de preços → o ajuste não roda e o Developer é alertado.
-- Lê o modelo sozinha (não aceita modelo de quem chama) e só alerta se o preço faltar de fato.
-- Não repete enquanto houver alerta igual, não resolvido, para o mesmo modelo. Devolve se alertou.
create or replace function public.emp_flyer_alertar_modelo_sem_preco(p_flyer_id uuid)
returns boolean
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
    v_modelo text;
    v_precos jsonb;
    v_titulo text;
begin
    perform public.emp_flyer__carregar(p_flyer_id, array['epm_flyer_ajustar']);
    select coalesce(nullif(btrim(valor), ''), 'gpt-4o-mini') into v_modelo
      from public.system_config where chave = 'empregabilidade_flyer_modelo';
    v_modelo := coalesce(v_modelo, 'gpt-4o-mini');
    begin
        select valor::jsonb into v_precos from public.system_config where chave = 'openai_precos_usd_por_milhao';
    exception when others then
        v_precos := null;
    end;
    if v_precos is not null and jsonb_typeof(v_precos) = 'object' and v_precos ? v_modelo then
        return false;
    end if;
    v_titulo := 'Modelo da IA do flyer sem preço cadastrado: ' || v_modelo;
    if exists (select 1 from public.alertas_sistema
                where origem = 'empregabilidade_flyer' and tipo = 'flyer_modelo_sem_preco'
                  and titulo = v_titulo and resolvido_em is null) then
        return false;
    end if;
    insert into public.alertas_sistema (origem, tipo, severidade, titulo, detalhe, acao_sugerida, referencia_id)
    values ('empregabilidade_flyer', 'flyer_modelo_sem_preco', 'atencao', v_titulo,
            'Os ajustes de flyer com IA estão recusados até o preço do modelo ser cadastrado: sem preço, o teto de custo por flyer não pode ser conferido.',
            'Cadastrar o preço do modelo em system_config.openai_precos_usd_por_milhao (Developer → Configurações).',
            p_flyer_id);
    return true;
end;
$$;

create or replace function public.emp_flyer_definir_logo(p_flyer_id uuid, p_logo_path text)
returns public.empregabilidade_flyers
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
    v_uid      uuid := auth.uid();
    v_nome     text;
    v_flyer    public.empregabilidade_flyers;
    v_anterior text;
begin
    v_flyer := public.emp_flyer__carregar(p_flyer_id, array['epm_flyer_ajustar']);
    if p_logo_path is not null
       and p_logo_path !~ ('^' || p_flyer_id::text || '/logo/[0-9]+\.(png|jpg)$') then
        raise exception 'caminho_invalido' using errcode = '22023';
    end if;
    v_nome     := public.emp_flyer_nome_autor();
    v_anterior := v_flyer.logo_path;

    update public.empregabilidade_flyers
       set logo_path = p_logo_path,
           status = 'rascunho',
           atualizado_por = v_uid,
           atualizado_por_nome = v_nome,
           atualizado_em = now()
     where id = p_flyer_id
    returning * into v_flyer;

    insert into public.empregabilidade_flyer_eventos (flyer_id, acao, usuario_id, usuario_nome, detalhe)
    values (p_flyer_id,
            case when p_logo_path is null then 'remover_logo' else 'enviar_logo' end,
            v_uid, v_nome,
            jsonb_build_object('logo_anterior', v_anterior, 'logo_nova', p_logo_path));
    return v_flyer;
end;
$$;

-- D7: grava os 2 PNGs finais. Recusa se o flyer mudou desde a leitura feita pela rota (`p_atualizado_em`),
-- para o PNG nunca ficar diferente do texto gravado. Não mexe em `atualizado_em`.
create or replace function public.emp_flyer_gerar_final(
    p_flyer_id uuid, p_arquivos jsonb, p_dados_vaga jsonb, p_atualizado_em timestamptz)
returns public.empregabilidade_flyers
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
    v_uid   uuid := auth.uid();
    v_nome  text;
    v_flyer public.empregabilidade_flyers;
begin
    v_flyer := public.emp_flyer__carregar(p_flyer_id, array['epm_flyer_finalizar']);
    if p_atualizado_em is null or v_flyer.atualizado_em is distinct from p_atualizado_em then
        raise exception 'flyer_mudou' using errcode = '55000';
    end if;
    if p_arquivos is null or jsonb_typeof(p_arquivos) <> 'object'
       or (select array_agg(k order by k) from jsonb_object_keys(p_arquivos) k) is distinct from array['retrato', 'vertical']
       or p_arquivos ->> 'retrato' is distinct from (p_flyer_id::text || '/final/retrato.png')
       or p_arquivos ->> 'vertical' is distinct from (p_flyer_id::text || '/final/vertical.png') then
        raise exception 'arquivos_invalidos' using errcode = '22023';
    end if;
    if p_dados_vaga is null or jsonb_typeof(p_dados_vaga) <> 'object' then
        raise exception 'dados_vaga_invalidos' using errcode = '22023';
    end if;
    v_nome := public.emp_flyer_nome_autor();

    update public.empregabilidade_flyers
       set arquivos = p_arquivos,
           dados_vaga = p_dados_vaga,
           status = 'final',
           finalizado_por = v_uid,
           finalizado_por_nome = v_nome,
           finalizado_em = now()
     where id = p_flyer_id
    returning * into v_flyer;

    insert into public.empregabilidade_flyer_eventos (flyer_id, acao, usuario_id, usuario_nome, detalhe)
    values (p_flyer_id, 'gerar_final', v_uid, v_nome, jsonb_build_object('arquivos', p_arquivos));
    return v_flyer;
end;
$$;

create or replace function public.emp_flyer_registrar_exportacao(p_flyer_id uuid, p_tamanho text)
returns public.empregabilidade_flyers
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
    v_flyer public.empregabilidade_flyers;
begin
    v_flyer := public.emp_flyer__carregar(p_flyer_id, array['epm_flyer_exportar']);
    if p_tamanho is null or p_tamanho not in ('retrato', 'vertical') then
        raise exception 'tamanho_invalido' using errcode = '22023';
    end if;
    if v_flyer.status <> 'final' then
        raise exception 'flyer_nao_final' using errcode = '55000';
    end if;
    insert into public.empregabilidade_flyer_eventos (flyer_id, acao, usuario_id, usuario_nome, detalhe)
    values (p_flyer_id, 'exportar', auth.uid(), public.emp_flyer_nome_autor(), jsonb_build_object('tamanho', p_tamanho));
    return v_flyer;
end;
$$;

create or replace function public.emp_flyer_excluir(p_flyer_id uuid)
returns public.empregabilidade_flyers
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
    v_uid   uuid := auth.uid();
    v_nome  text;
    v_flyer public.empregabilidade_flyers;
begin
    v_flyer := public.emp_flyer__carregar(p_flyer_id, array['epm_flyer_excluir']);
    v_nome  := public.emp_flyer_nome_autor();
    update public.empregabilidade_flyers
       set excluido_por = v_uid, excluido_por_nome = v_nome, excluido_em = now()
     where id = p_flyer_id
    returning * into v_flyer;
    insert into public.empregabilidade_flyer_eventos (flyer_id, acao, usuario_id, usuario_nome, detalhe)
    values (p_flyer_id, 'excluir', v_uid, v_nome, jsonb_build_object('arquivos', v_flyer.arquivos, 'logo', v_flyer.logo_path));
    return v_flyer;
end;
$$;

-- P4: usos de IA do próprio login hoje (fuso de Fortaleza), criação e ajustes somados.
create or replace function public.emp_flyer_ia_usos_hoje()
returns integer
language plpgsql
stable
security definer
set search_path = public, pg_temp
as $$
begin
    if auth.uid() is null then
        raise exception 'nao_autenticado' using errcode = '42501';
    end if;
    if not (public.has_permission('epm_flyer_criar', 'read') or public.has_permission('epm_flyer_ajustar', 'read')) then
        raise exception 'sem_permissao' using errcode = '42501';
    end if;
    return (
        select count(*)::integer from public.empregabilidade_flyer_eventos
         where usuario_id = auth.uid()
           and acao in ('criar', 'ajustar_ia')
           and criado_em >= (date_trunc('day', now() at time zone 'America/Fortaleza') at time zone 'America/Fortaleza'));
end;
$$;

-- ─── 7. Grants ───────────────────────────────────────────────────────────────
-- Supabase concede execute em funções novas a anon/authenticated por padrão: revogar explicitamente.

-- Internas: nenhum papel do portal executa.
revoke execute on function public.emp_flyer_nome_autor() from public, anon, authenticated;
revoke execute on function public.emp_flyer__limite_ajustes() from public, anon, authenticated;
revoke execute on function public.emp_flyer__carregar(uuid, text[]) from public, anon, authenticated;
revoke execute on function public.emp_flyer__alertar_limite(uuid, numeric, text) from public, anon, authenticated;

-- Usadas pelas policies (avaliadas como o logado) e pelas rotas: só `authenticated`.
do $$
declare
    f text;
begin
    foreach f in array array[
        'public.emp_flyer_dono_da_vaga(uuid)',
        'public.emp_flyer_dono_do_flyer(uuid)',
        'public.emp_flyer_dono_do_caminho(text)',
        'public.emp_flyer_criar(uuid, jsonb, jsonb)',
        'public.emp_flyer_ajustar(uuid, jsonb, text, numeric)',
        'public.emp_flyer_somar_custo_ajuste(uuid, numeric)',
        'public.emp_flyer_alertar_modelo_sem_preco(uuid)',
        'public.emp_flyer_definir_logo(uuid, text)',
        'public.emp_flyer_gerar_final(uuid, jsonb, jsonb, timestamptz)',
        'public.emp_flyer_registrar_exportacao(uuid, text)',
        'public.emp_flyer_excluir(uuid)',
        'public.emp_flyer_ia_usos_hoje()'
    ] loop
        execute format('revoke execute on function %s from public, anon', f);
        execute format('grant execute on function %s to authenticated', f);
    end loop;
end;
$$;
