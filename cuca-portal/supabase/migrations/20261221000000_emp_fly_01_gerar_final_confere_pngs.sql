-- S-EMP-FLY-01: "Gerar final" só conclui se os 2 PNGs foram gravados depois da última mudança do flyer
-- (decisão do Junior, 2026-12-17, sobre o achado M1 da revisão).
--
-- Motivo: o dono da vaga pode chamar `emp_flyer_gerar_final` direto, com o login que está no navegador,
-- sem passar pela rota que gera os PNGs. O flyer virava `final` sem imagem nenhuma, ou com a imagem de um
-- texto antigo, e a garantia D7 (PNG final igual ao texto gravado) caía.
--
-- O que muda: a função confere em `storage.objects` se `{id}/final/retrato.png` e `{id}/final/vertical.png`
-- existem e se os dois são mais novos que `atualizado_em`. Se não, recusa com `imagens_desatualizadas`
-- (55000). Vale também para as contas Developer: é integridade, não permissão.
--   - `atualizado_em` só muda com texto novo (`emp_flyer_ajustar`) ou logo nova (`emp_flyer_definir_logo`);
--     `emp_flyer_gerar_final` não mexe nele;
--   - `storage.objects.updated_at` é gravado no upload e renovado por gatilho quando o arquivo é substituído;
--   - a sessão não grava no bucket (migration 20261217010002): só as rotas, com o client admin.
--
-- Mesma assinatura, então os grants atuais são mantidos. Idempotente: `create or replace`.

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
    -- Só a versão atual de cada arquivo conta (o storage guarda versões arquivadas e marcas de exclusão).
    if (select count(distinct o.name)
          from storage.objects o
         where o.bucket_id = 'empregabilidade-flyers'
           and o.name in (p_arquivos ->> 'retrato', p_arquivos ->> 'vertical')
           and o.archived_at is null
           and not o.is_delete_marker
           and o.updated_at > v_flyer.atualizado_em) <> 2 then
        raise exception 'imagens_desatualizadas' using errcode = '55000';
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
