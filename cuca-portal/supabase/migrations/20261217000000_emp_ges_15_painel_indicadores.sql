-- S-EMP-GES-15: indicadores do painel principal de Empregabilidade contados na base inteira.
--
-- A rota api/empregabilidade/analytics fazia 7 buscas sem paginação e contava no servidor. O PostgREST
-- corta toda resposta em 1.000 linhas (inclusive com a chave de serviço), e talent_bank (~1.800) e
-- candidaturas (~4.700) já passam disso: totais, distribuições e o ranking de vagas mais disputadas
-- eram calculados sobre uma parte da base.
--
-- Esta função conta tudo no banco e devolve um jsonb pequeno, com as mesmas regras de rótulo da rota
-- (status vazio → "desconhecido", escolaridade vazia → "Não informado" etc.). O corte do nome da área
-- no "(" e os top 8/11 continuam na rota, como antes.
--
-- Segurança igual à de hoje: só a rota chama, com a chave de serviço. SECURITY INVOKER e EXECUTE só
-- para service_role; nenhum perfil logado lê esses totais direto pelo banco.
-- Só aditiva e idempotente: nenhuma tabela, coluna ou policy muda.

CREATE OR REPLACE FUNCTION public.emp_painel_indicadores()
RETURNS jsonb
LANGUAGE sql
STABLE
SECURITY INVOKER
SET search_path = public
AS $$
    SELECT jsonb_build_object(
        'tb_por_status', COALESCE((
            SELECT jsonb_object_agg(s, n) FROM (
                SELECT COALESCE(NULLIF(t.status, ''), 'desconhecido') AS s, count(*) AS n
                FROM public.talent_bank t GROUP BY 1
            ) x), '{}'::jsonb),
        'tb_com_skills', (SELECT count(*) FROM public.talent_bank t WHERE t.skills_jsonb IS NOT NULL),
        'tb_primeiro_emprego', (SELECT count(*) FROM public.talent_bank t WHERE t.skills_jsonb IS NOT NULL AND t.primeiro_emprego IS TRUE),
        'tb_por_area', COALESCE((
            SELECT jsonb_object_agg(a, n) FROM (
                SELECT area AS a, count(*) AS n
                FROM public.talent_bank t
                CROSS JOIN LATERAL unnest(COALESCE(t.area_interesse, '{}'::text[])) AS area
                WHERE t.status = 'disponivel' AND area IS NOT NULL
                GROUP BY 1
            ) x), '{}'::jsonb),
        'tb_por_escolaridade', COALESCE((
            SELECT jsonb_object_agg(e, n) FROM (
                SELECT COALESCE(NULLIF(t.escolaridade_normalizada, ''), 'Não informado') AS e, count(*) AS n
                FROM public.talent_bank t GROUP BY 1
            ) x), '{}'::jsonb),
        'vagas_por_status', COALESCE((
            SELECT jsonb_object_agg(s, n) FROM (
                SELECT COALESCE(NULLIF(v.status, ''), 'desconhecido') AS s, count(*) AS n
                FROM public.vagas v GROUP BY 1
            ) x), '{}'::jsonb),
        'cand_por_status', COALESCE((
            SELECT jsonb_object_agg(s, n) FROM (
                SELECT COALESCE(NULLIF(c.status, ''), 'desconhecido') AS s, count(*) AS n
                FROM public.candidaturas c GROUP BY 1
            ) x), '{}'::jsonb),
        'vagas_mais_disputadas', COALESCE((
            SELECT jsonb_agg(jsonb_build_object('titulo', d.titulo, 'empresa', d.empresa, 'total', d.total)
                             ORDER BY d.total DESC, d.vaga_id)
            FROM (
                SELECT c.vaga_id,
                       COALESCE(v.titulo, 'Vaga sem título') AS titulo,
                       COALESCE(e.nome, 'Empresa não informada') AS empresa,
                       count(*) AS total
                FROM public.candidaturas c
                LEFT JOIN public.vagas v ON v.id = c.vaga_id
                LEFT JOIN public.empresas e ON e.id = v.empresa_id
                WHERE c.vaga_id IS NOT NULL
                GROUP BY c.vaga_id, v.titulo, e.nome
                ORDER BY count(*) DESC, c.vaga_id
                LIMIT 5
            ) d), '[]'::jsonb)
    );
$$;

COMMENT ON FUNCTION public.emp_painel_indicadores() IS
    'S-EMP-GES-15: agregados do painel de Empregabilidade na base inteira (sem o corte de 1.000 linhas). Só para service_role.';

REVOKE EXECUTE ON FUNCTION public.emp_painel_indicadores() FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.emp_painel_indicadores() TO service_role;
