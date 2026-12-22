-- S-EMP-FLY-04: a copy do flyer passa a usar o gpt-6-luna (decisão do Junior, 2026-12-22). O gpt-4o-mini sai do ar
-- na OpenAI em 14/01/2027.
--
-- 1. Cadastra o preço do modelo (US$ por milhão de tokens, tarifa Standard, contexto curto; página oficial da OpenAI,
--    2026-12-22). Só acrescenta a chave: os preços dos outros modelos, usados pelo worker e pelo motor-agente, ficam.
-- 2. Troca o modelo do flyer, só se ainda for o inicial, para não desfazer uma troca futura feita no Developer.
--
-- Idempotente.

update public.system_config
   set valor = (valor::jsonb || '{"gpt-6-luna": {"in": 0.10, "cached_in": 0.01, "out": 0.50}}'::jsonb)::text,
       updated_at = now()
 where chave = 'openai_precos_usd_por_milhao'
   and not (valor::jsonb ? 'gpt-6-luna');

update public.system_config
   set valor = 'gpt-6-luna', updated_at = now()
 where chave = 'empregabilidade_flyer_modelo'
   and btrim(valor) = 'gpt-4o-mini';
