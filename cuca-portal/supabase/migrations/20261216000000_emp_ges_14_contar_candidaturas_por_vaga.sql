-- S-EMP-GES-14: total real de candidaturas por vaga/seleção nas listas do portal.
--
-- As listas de Vagas e Seleções buscavam uma linha por candidatura e contavam no navegador. O PostgREST
-- corta toda resposta em 1.000 linhas, e as vagas já passam de 3.000 candidaturas: vagas cujas linhas
-- ficavam depois da linha 1.000 apareciam com 0 ou com número parcial (ex.: #194 com 7 mostrando 0).
--
-- Esta função conta no banco e devolve uma linha por vaga. SECURITY INVOKER: as policies de RLS de
-- `candidaturas` continuam valendo, então cada pessoa vê o total só das candidaturas que já podia ver
-- (mesma visibilidade da consulta anterior). Só aditiva e idempotente: nenhuma tabela, coluna ou policy muda.

CREATE OR REPLACE FUNCTION public.emp_contar_candidaturas_por_vaga(p_vaga_ids uuid[])
RETURNS TABLE (vaga_id uuid, total bigint)
LANGUAGE sql
STABLE
SECURITY INVOKER
SET search_path = public
AS $$
    SELECT c.vaga_id, count(*)::bigint AS total
    FROM public.candidaturas c
    WHERE c.vaga_id = ANY (p_vaga_ids)
    GROUP BY c.vaga_id;
$$;

COMMENT ON FUNCTION public.emp_contar_candidaturas_por_vaga(uuid[]) IS
    'S-EMP-GES-14: total de candidaturas por vaga (enviadas ou não à empresa), respeitando a RLS de candidaturas.';

REVOKE EXECUTE ON FUNCTION public.emp_contar_candidaturas_por_vaga(uuid[]) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.emp_contar_candidaturas_por_vaga(uuid[]) TO authenticated;
