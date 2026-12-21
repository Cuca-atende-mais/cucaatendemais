-- S-EMP-FLY-01: escrita nos flyers só pelas funções emp_flyer_* (decisão do Junior, 2026-12-17).
--
-- Motivo: com INSERT/UPDATE liberados para `authenticated`, o próprio dono da vaga conseguia, com o login
-- que está no navegador, escrever direto nas tabelas sem passar pelas regras das funções: zerar o custo
-- e furar o teto dos ajustes (D21), gravar evento em nome de outra pessoa (D8), criar flyer em vaga
-- fechada (D9) e marcar o flyer como final sem os PNGs. No storage, podia sobrescrever os PNGs finais.
--
-- Depois desta migration:
--   - tabelas: `authenticated` só lê (SELECT, com as policies de permissão + dono). Toda escrita passa
--     pelas funções `security definer`, que rodam como dona das tabelas e conferem as regras;
--   - storage do bucket `empregabilidade-flyers`: `authenticated` só lê (policy de select mantida).
--     Upload, troca e remoção são feitos pelas rotas do portal com o client admin, depois de
--     `exigirPermissao` e da função correspondente (AC9).
--
-- Idempotente: `revoke` e `drop policy if exists`.

revoke insert, update on public.empregabilidade_flyers from authenticated;
revoke insert on public.empregabilidade_flyer_eventos from authenticated;

drop policy if exists emp_flyers_insert on public.empregabilidade_flyers;
drop policy if exists emp_flyers_update on public.empregabilidade_flyers;
drop policy if exists emp_flyer_eventos_insert on public.empregabilidade_flyer_eventos;

drop policy if exists emp_flyers_storage_insert on storage.objects;
drop policy if exists emp_flyers_storage_update on storage.objects;
drop policy if exists emp_flyers_storage_delete on storage.objects;
