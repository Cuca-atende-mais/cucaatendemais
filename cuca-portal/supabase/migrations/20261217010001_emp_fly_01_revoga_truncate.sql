-- S-EMP-FLY-01: complemento da 20261217010000_emp_fly_01_base_flyers.sql (aplicado como `emp_fly_01_revoga_truncate`).
-- O Supabase concede ALL a `authenticated` por padrão; TRUNCATE passa por cima da RLS e apagaria o
-- registro de ações (D8). REFERENCES e TRIGGER também não são usados pelo portal. Idempotente.
revoke truncate, references, trigger on public.empregabilidade_flyers from authenticated;
revoke truncate, references, trigger on public.empregabilidade_flyer_eventos from authenticated;
