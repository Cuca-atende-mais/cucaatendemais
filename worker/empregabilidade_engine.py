"""
S29-S31 — Motor de Empregabilidade via WhatsApp
Instância unificada: atende empresa, candidato ativo e grande público no mesmo número.

Máquina de estados armazenada em conversas.metadata["empreg_fluxo"].
"""

import os
import re
import json
import logging
import asyncio
import hashlib
import hmac
import time
import unicodedata
import contextvars
import threading
from contextlib import asynccontextmanager
from datetime import date
from urllib.parse import urlencode, urlparse, parse_qs
from supabase import create_client, Client
from llm_usage import registrar_uso

logger = logging.getLogger("empregabilidade_engine")

SUPABASE_URL = os.getenv("SUPABASE_URL")
SUPABASE_KEY = os.getenv("SUPABASE_SERVICE_ROLE_KEY") or os.getenv("SUPABASE_ANON_KEY")
PORTAL_URL = os.getenv("PORTAL_URL", "https://www.cucaatendemais.com.br")
_LINK_SECRET = os.getenv("EMPREGABILIDADE_LINK_SECRET", "")


class _EmptySupabaseResult:
    data: list = []


class _EmptySupabaseTable:
    def select(self, *args, **kwargs):
        return self

    def eq(self, *args, **kwargs):
        return self

    def ilike(self, *args, **kwargs):
        return self

    def in_(self, *args, **kwargs):
        return self

    def order(self, *args, **kwargs):
        return self

    def limit(self, *args, **kwargs):
        return self

    def single(self):
        return self

    def maybe_single(self):
        return self

    @property
    def not_(self):
        return self

    def execute(self):
        return _EmptySupabaseResult()


class _EmptySupabaseClient:
    def table(self, *args, **kwargs):
        return _EmptySupabaseTable()


supabase: Client | _EmptySupabaseClient = (
    create_client(SUPABASE_URL, SUPABASE_KEY)
    if SUPABASE_URL and SUPABASE_KEY
    else _EmptySupabaseClient()
)

_PALAVRAS_ENCERRAR = {
    "tchau", "até mais", "até logo", "encerrar", "finalizar", "obrigado",
    "obrigada", "valeu", "pronto", "pode fechar", "ok pode fechar",
    "nada mais", "só isso", "era isso",
}
# S-EMP-AUD-040: complemento a `_PALAVRAS_ENCERRAR`/`_quer_encerrar` (abaixo) só para a etapa
# `fora_horario_aguardando_assunto` — um yes/no fechado ("posso te ajudar com mais alguma
# coisa?"). Verificado durante a implementação que `_quer_encerrar` (desenhada pra texto livre
# em qualquer etapa) NÃO cobre respostas curtas isoladas: `_quer_encerrar("não")`,
# `_quer_encerrar("nada")` e `_quer_encerrar("pode encerrar")` retornam `False`, embora a story
# cite as três como negação esperada (AC4). Ver `_quer_encerrar_fora_horario`.
_NEGATIVO_FORA_HORARIO_CURTO = (
    "não", "nao", "n", "nada", "negativo",
    "não precisa", "nao precisa", "pode encerrar",
    "não, obrigado", "nao, obrigado", "não obrigado", "nao obrigado",
    "nada, obrigado", "nada obrigado",
)
_REGEX_NUMERO_VAGA_ISOLADO = re.compile(r"(?:^|\s)(\d{1,4})(?:\s|$)")

# S-ATD-04: seleção da vaga para editar ou cancelar pelo WhatsApp.
# Regra única (AC1): o que cada ação NÃO deixa listar nem escolher.
_STATUS_EXCLUIDOS_ACAO_VAGA = {
    "edicao": ("cancelada", "preenchida"),
    "cancelamento": ("cancelada",),
}
_ETAPA_SELECAO_ACAO_VAGA = {
    "edicao": "selecionando_vaga_edicao",
    "cancelamento": "selecionando_vaga_cancelamento",
}
_LIMITE_LISTA_VAGAS_ACAO = 10
# Na lista do cancelamento, as preenchidas aparecem depois das demais (ver _buscar_vagas_selecionaveis).
_STATUS_FIM_DA_LISTA_ACAO = "preenchida"
# Chaves do fluxo que só valem durante a seleção (AC4, AC8 a AC10).
_CHAVE_VAGAS_LISTADAS_ACAO = "vagas_listadas_acao"
_CHAVE_ERROS_SELECAO_VAGA = "erros_selecao_vaga"
# AC9: no 2º erro seguido o bot oferece as saídas; no erro seguinte, transfere.
_ERROS_SELECAO_VAGA_OFERTA_SAIDA = 2
# Aceita "1", "#111", "# 111", "vaga 111", "1." e "111?". O "#" encostado no número não casava no
# regex antigo. A pontuação final só conta seguida de espaço ou fim, para "12.345.678/0001-99"
# (CNPJ) continuar sem casar.
_REGEX_ESCOLHA_VAGA = re.compile(r"(?:^|\s)(?:#\s?)?(\d{1,4})(?=\s|$|[.,!?;:](?:\s|$))")
_POSICAO_POR_EXTENSO = {
    "um": 1, "uma": 1, "primeiro": 1, "primeira": 1,
    "dois": 2, "duas": 2, "segundo": 2, "segunda": 2,
    "tres": 3, "terceiro": 3, "terceira": 3,
}
_PREFIXOS_ESCOLHA_POR_EXTENSO = ("a vaga ", "vaga ", "a ", "o ")
_PEDIDO_ATENDENTE_CURTO = {"atendente", "equipe", "humano", "atendimento", "a equipe", "um atendente"}
_MSG_OFERTA_SAIDA_SELECAO_VAGA = (
    "Não consegui identificar a vaga. Responda *menu* para voltar às opções "
    "ou *atendente* para falar com a equipe."
)

_MENU_ACOES_EMPRESA = (
    "1️⃣ Cadastrar nova vaga\n"
    "2️⃣ Consultar status de uma vaga\n"
    "3️⃣ Editar uma vaga\n"
    "4️⃣ Cancelar uma vaga\n\n"
    "Responda com *1*, *2*, *3* ou *4*."
)

_AFIRMATIVO_CONFIRMACAO = ("sim", "s", "confirmar", "confirmo", "ok")
_AFIRMATIVO_CONFIRMACAO_DETALHADA = (
    *_AFIRMATIVO_CONFIRMACAO,
    "correto",
    "certo",
    "isso",
)
_AFIRMATIVO_CANCELAMENTO = (*_AFIRMATIVO_CONFIRMACAO, "yes")
_AFIRMATIVO_CRIAR_VAGA = ("sim", "s", "quero", "vou", "yes", "ok", "1")
_AFIRMATIVO_ROTA = (*_AFIRMATIVO_CONFIRMACAO_DETALHADA, "exato")
# "voltar"/"volta"/"menu" entram aqui de propósito: na etapa oferecendo_atendente_humano
# o lead que digita o comando de voltar quer exatamente o mesmo efeito de um "não" (recusar
# o transbordo e retomar a etapa anterior) — antes disso a mensagem "voltar"
# caía no fallback genérico e repetia a pergunta pra sempre (loop reportado
# pelo Junior em 2026-08-27). "menu" incluído junto quando o comando exibido ao
# lead passou de "voltar" para "menu" (pedido do Junior 2026-09-04) — sem isso o
# lead que digita "menu" aqui reabriria exatamente o loop de 27/08.
_NEGATIVO_ATENDENTE_HUMANO = ("não", "nao", "n", "negativo", "voltar", "volta", "menu")
# S-EMP-AUD-032: subido de 2 pra 3 como paliativo — o BUG-04 da auditoria de 27/08 mostrou uma
# conversa dormente há 9 dias sendo escalada na 1ª mensagem de retorno, porque o contador de
# falha não expira com o tempo (só a S-EMP-AUD-033 resolve a causa raiz). 1 tentativa a mais dá
# mais margem em qualquer cenário de "quase-limiar", não só o de retorno tardio.
_LIMIAR_FALHAS_OFERTA_ATENDENTE = 3
_ETAPAS_OFERTA_ATENDENTE = {
    "listou_categorias",
    "listando_cargos_selecao",
    "aguardando_escolha_unidade",
    # S-EMP-AUD-023 passo 2: novas etapas de listagem por cargo consolidado
    "listou_cargos_consolidados",
    "listou_ocorrencias_cargo",
    # 2026-09-15: entrou junto com a correção do loop de "Siim". Desde a S-ATD-02 a expiração de
    # 24h vale para toda etapa não protegida, então este conjunto só controla o contador de falhas.
    "confirmando_interesse_vaga",
}
# S-EMP-AUD-033: BUG-04 da auditoria de 27/08 — uma conversa dormente há 9 dias voltou e foi
# escalada pra atendente na 1ª mensagem, porque nenhuma etapa/contador tinha noção de tempo.
# Decisão do Junior (2026-08-28): 24h de inatividade reseta a etapa. A S-ATD-02 estendeu a regra
# para todas as etapas (ver `_ETAPAS_PROTEGIDAS_DO_RESET` logo abaixo).
_LIMIAR_INATIVIDADE_HORAS = 24
# S-ATD-02 (decisão do Junior, 07/12/2026): regra invertida. Antes só uma lista fechada de etapas
# expirava (`_ETAPAS_EXPIRAM_POR_INATIVIDADE`, removida) e qualquer etapa fora dela prendia o lead
# para sempre na pergunta antiga. Agora TODA etapa expira depois de `_LIMIAR_INATIVIDADE_HORAS`,
# inclusive etapas criadas no futuro, exceto as protegidas abaixo (ver `_limiar_inatividade_horas`):
#   - `aguardando_confirmacao_candidatura`: enquanto `link_candidatura` estiver válido;
#   - `aguardando_retorno_*`: enquanto o link do formulário (48h) estiver válido, para o aviso
#     proativo de `_empregabilidade_notify_tick` continuar achando a conversa pela etapa;
#   - `confirmando_presenca_telefone`: sem prazo, nunca expira por inatividade.
_ETAPAS_RETORNO_FORMULARIO = (
    "aguardando_retorno_vaga",
    "aguardando_retorno_edicao",
    "aguardando_retorno_selecao",
)
_ETAPAS_PROTEGIDAS_DO_RESET = frozenset({
    "aguardando_confirmacao_candidatura",
    *_ETAPAS_RETORNO_FORMULARIO,
    "confirmando_presenca_telefone",
})
# Validade do link do formulário do portal (`_assinar_link_portal`, padrão 48h). Usada para gravar
# `link_formulario_exp` no fluxo e como prazo de proteção das conversas que já estavam numa etapa
# `aguardando_retorno_*` antes desse campo existir.
_TTL_LINK_FORMULARIO_HORAS = 48
# Marcadores que o portal grava no fluxo quando o formulário é preenchido. Enquanto um deles está
# no fluxo, a confirmação ainda não foi entregue (o aviso proativo só troca a etapa quando o envio
# dá certo), e o reset apagaria o número da vaga/candidatura antes de a empresa ou o lead recebê-lo.
_MARCADORES_CONFIRMACAO_PENDENTE = {
    "aguardando_retorno_vaga": ("vaga_criada_id",),
    "aguardando_retorno_selecao": ("vaga_criada_id",),
    "aguardando_retorno_edicao": ("vaga_editada_id",),
    "aguardando_confirmacao_candidatura": ("candidatura_criada_id", "curriculo_publico_salvo"),
}
# Campos que a empresa leva para depois do reset (ela continua reconhecida pelo bot).
_CAMPOS_VINCULO_EMPRESA = ("empresa_id", "empresa_nome", "empresa_nome_exibicao", "cnpj")
# Campos do lead que sobrevivem ao reset (só aceleram uma próxima candidatura).
_CAMPOS_PRESERVADOS_RESET_PUBLICO = ("historico_vagas_aplicadas", "nome_candidato_prefill")
# S-ATD-03 (AC1, AC2): comando "menu" e variações, com número de opção opcional ("menu 3"). Só vale
# para mensagens de até `_MAX_PALAVRAS_COMANDO_MENU` palavras, para não capturar texto livre que
# contenha a palavra "menu" (ex.: "trabalhei montando o menu do restaurante"). Aplicada sobre o
# texto normalizado por `_normalizar_texto_curto`.
_MAX_PALAVRAS_COMANDO_MENU = 4
_REGEX_COMANDO_MENU = re.compile(
    r"^(?:menu|meni|menuu|menu principal|(?:voltar|volta) (?:ao|pro) menu|ir (?:pro|para o) menu)"
    r"(?: ?(\d{1,2}))?$"
)
# Saudação curta isolada ("oi", "bom dia", "???"), sem nenhum pedido junto. Aplicada sobre o texto
# já normalizado por `_normalizar_texto_curto` (minúsculo, sem acento, sem pontuação).
_REGEX_SAUDACAO = re.compile(
    r"^(?:(?:o+i+e*|ola+|opa+|e+ ?a+i+|eae|bo[mn] ?dia+|boa ?tarde|boa ?noite|tudo bem|tudo bom|"
    r"tudo certo|td bem|blz|beleza|hello|hi)(?: |$))+$"
)
_ETAPA_ANTERIOR = {
    "listou_categorias": "inicio",
    "listou_vagas": "listou_categorias",
    "listando_cargos_selecao": "listou_vagas",
    "aguardando_escolha_unidade": "listou_vagas",
    # S-EMP-AUD-023 passo 2 (seção 5, regra 6): "voltar" nas etapas novas
    "listou_cargos_consolidados": "inicio",
    "listou_ocorrencias_cargo": "listou_cargos_consolidados",
}
_RESPOSTAS_ENTREVISTA_BINARIA = ("sim", "s", "não", "nao", "n", "✅", "❌")
_CONFIRMA_ENTREVISTA = ("sim", "s", "✅")


def _confirmacao_presenca_selecao_ativa() -> bool:
    """S-EMP-GES-01 (D3, 2026-10-08): a resposta automática de SIM/NÃO para quem está "selecionado" numa
    seleção fica pausada — o candidato aguarda a empresa se comunicar. Religar = definir
    EMPREG_CONFIRMACAO_PRESENCA_SELECAO_ATIVA=true no cuca-worker; ausente ou outro valor mantém pausado."""
    return os.getenv("EMPREG_CONFIRMACAO_PRESENCA_SELECAO_ATIVA", "").strip().lower() == "true"
_ETAPAS_NOTIFY_PORTAL = (
    "aguardando_retorno_vaga",
    "aguardando_retorno_edicao",
    "aguardando_confirmacao_candidatura",
    "aguardando_retorno_selecao",
)


def _assinar_link_portal(path: str, params: dict, ttl_horas: int = 48) -> str:
    """Gera link do portal com HMAC e expiração para evitar capability URL crua."""
    clean_params = {
        key: str(value)
        for key, value in params.items()
        if value is not None and str(value) != ""
    }
    if not _LINK_SECRET:
        logger.error(
            "[link-assinado] EMPREGABILIDADE_LINK_SECRET não configurada — gerando link SEM assinatura"
        )
        return f"{PORTAL_URL}{path}?{urlencode(clean_params)}"

    signed_params = {
        **clean_params,
        "exp": str(int(time.time()) + ttl_horas * 3600),
    }
    canonical = urlencode(sorted(signed_params.items()))
    sig = hmac.new(_LINK_SECRET.encode(), canonical.encode(), hashlib.sha256).hexdigest()
    return f"{PORTAL_URL}{path}?{urlencode({**signed_params, 'sig': sig})}"


def _exp_link_formulario() -> int:
    """S-ATD-02 (AC2): momento (epoch) em que vence o link do formulário recém-gerado. Gravado no
    fluxo como `link_formulario_exp` junto com a etapa `aguardando_retorno_*`, porque o link em si
    não é guardado e, sem `EMPREGABILIDADE_LINK_SECRET`, nem leva `exp` na URL."""
    return int(time.time()) + _TTL_LINK_FORMULARIO_HORAS * 3600


def _link_candidatura_ainda_valido(link: str) -> bool:
    """S-EMP-AUD-033: só confere o prazo `exp` (HMAC, `_assinar_link_portal`) — não revalida a
    assinatura em si (isso já acontece no portal quando o candidato abre o link). Usado por
    `_resetar_fluxo_por_inatividade` pra decidir se `aguardando_confirmacao_candidatura` merece a
    exceção (não resetar enquanto o link ainda funciona) ou se já não faz mais sentido manter."""
    if not link:
        return False
    try:
        exp_valores = parse_qs(urlparse(link).query).get("exp")
        if not exp_valores:
            return False
        return int(exp_valores[0]) > int(time.time())
    except (ValueError, TypeError):
        return False


def _criar_ou_recuperar_talent_bank(nome: str, telefone: str) -> str:
    """Cria/recupera candidato por telefone para o currículo público estruturado."""
    tel_norm = re.sub(r"\D", "", telefone or "")
    if (len(tel_norm) in (12, 13)) and tel_norm.startswith("55"):
        tel_norm = tel_norm[2:]
    if not tel_norm:
        raise RuntimeError("telefone obrigatório para criar currículo público")

    existing = (
        supabase.table("talent_bank")
        .select("id")
        .eq("telefone", tel_norm)
        .limit(1)
        .execute()
    )
    rows = existing.data or []
    payload = {
        "nome": nome,
        "telefone": tel_norm,
    }
    if rows:
        # S-EMP-GES-10 (AC6): no cadastro existente, mantém o status. Um talento "contratado" não
        # volta a "disponivel" só por preencher o currículo público.
        talent_id = rows[0]["id"]
        supabase.table("talent_bank").update(payload).eq("id", talent_id).execute()
        return talent_id

    created = supabase.table("talent_bank").insert({**payload, "status": "disponivel"}).execute()
    created_rows = created.data or []
    if not created_rows:
        raise RuntimeError("não foi possível criar candidato no banco de talentos")
    return created_rows[0]["id"]


# ---------------------------------------------------------------------------
# Envio de mensagem de texto via Meta Cloud API (S-WM-02)
# ---------------------------------------------------------------------------

def _montar_historico(conversa_id: str, limite: int = 6) -> str:
    """Busca últimas mensagens da conversa e formata como histórico legível."""
    try:
        res = (
            supabase.table("mensagens")
            .select("remetente, conteudo, created_at")
            .eq("conversa_id", conversa_id)
            .order("created_at", desc=True)
            .limit(limite)
            .execute()
        )
        msgs = list(reversed(res.data or []))
        if not msgs:
            return "(sem histórico disponível)"
        linhas = []
        for m in msgs:
            quem = "👤 Lead" if m["remetente"] == "lead" else "🤖 IA"
            conteudo = (m["conteudo"] or "")[:120]
            linhas.append(f"{quem}: {conteudo}")
        return "\n".join(linhas)
    except Exception:
        return "(erro ao carregar histórico)"


def _ultima_mensagem_bot(conversa_id: str) -> str | None:
    """Busca a última mensagem enviada pelo agente, para dar contexto ao
    classificador semântico (S-WM-20 Task 3)."""
    try:
        res = (
            supabase.table("mensagens")
            .select("conteudo")
            .eq("conversa_id", conversa_id)
            .eq("remetente", "agente")
            .order("created_at", desc=True)
            .limit(1)
            .execute()
        )
        rows = res.data or []
        return rows[0]["conteudo"] if rows else None
    except Exception:
        return None


def _get_meta_phone(agente_tipo: str) -> tuple[str, str]:
    """Retorna (phone_number_id, system_token) para o agente desde meta_phone_numbers."""
    try:
        res = supabase.table("meta_phone_numbers") \
            .select("phone_number_id") \
            .eq("agente_tipo", agente_tipo) \
            .eq("ativo", True) \
            .order("phone_number_id") \
            .limit(1) \
            .single() \
            .execute()
        pnid = (res.data or {}).get("phone_number_id", "")
    except Exception as exc:
        logger.error("[meta-phone] Erro ao buscar phone_number_id para %s: %s", agente_tipo, exc)
        pnid = ""
    return pnid, os.getenv("META_SYSTEM_USER_TOKEN", "")


async def _enviar(instance_name: str, token: str, phone: str, texto: str, conversa_id: str = "", lead_id: str = "") -> bool:
    """Envia texto via Meta.

    `token` permanece na assinatura por compatibilidade com chamadas antigas;
    o envio real usa META_SYSTEM_USER_TOKEN, como já ocorria historicamente.
    """
    from meta_adapter_outbound import _meta_enviar  # noqa: PLC0415
    ok = await _meta_enviar(
        instance_name,
        phone,
        texto,
        os.getenv("META_SYSTEM_USER_TOKEN", ""),
    )
    # Gravar no painel somente em envio bem-sucedido (AC #8)
    if ok and conversa_id:
        def _inserir():
            return supabase.table("mensagens").insert({
                "conversa_id": conversa_id,
                "lead_id": lead_id or None,
                "remetente": "agente",
                "tipo": "text",
                "conteudo": texto,
            }).execute()
        try:
            await asyncio.to_thread(_inserir)
        except Exception as _e:
            logger.error(f"[_enviar] Falha ao gravar mensagem bot no DB: {_e}", exc_info=True)
    return ok


# ---------------------------------------------------------------------------
# Consulta CNPJ Brasil API (Receita Federal)
# ---------------------------------------------------------------------------

async def _consultar_cnpj(cnpj: str) -> dict | None:
    """Retorna dados da empresa pelo CNPJ via API pública cnpj.ws ou None se inválido/não encontrado."""
    cnpj_limpo = re.sub(r"\D", "", cnpj)
    if len(cnpj_limpo) != 14:
        return None
    try:
        import httpx  # noqa: PLC0415
        async with httpx.AsyncClient(timeout=10) as client:
            res = await client.get(f"https://publica.cnpj.ws/cnpj/{cnpj_limpo}")
            if res.status_code == 200:
                return res.json()
            return None
    except Exception as e:
        logger.warning(f"[CNPJ API] Erro ao consultar {cnpj_limpo[:6]}********: {e}")
        return None


def _formatar_dados_cnpj(dados: dict) -> str:
    """Formata os dados retornados pela API em uma mensagem legível."""
    nome = dados.get("razao_social") or dados.get("nome_fantasia") or "Não informado"
    fantasia = dados.get("nome_fantasia") or ""
    cnpj_fmt = dados.get("cnpj") or ""
    situacao = (dados.get("situacao_cadastral") or {}).get("descricao", "")
    endereco = dados.get("estabelecimento", {}) or {}
    logradouro = endereco.get("logradouro") or ""
    numero = endereco.get("numero") or ""
    municipio = (endereco.get("municipio") or {}).get("descricao", "")
    uf = endereco.get("uf") or ""
    email = endereco.get("email") or ""
    telefone1 = endereco.get("telefone1") or ""

    linhas = [
        "📋 *Dados encontrados na Receita Federal:*",
        f"🏢 *Razão Social:* {nome}",
    ]
    if fantasia and fantasia.upper() != nome.upper():
        linhas.append(f"🏷️ *Nome Fantasia:* {fantasia}")
    linhas.append(f"🔢 *CNPJ:* {cnpj_fmt}")
    if situacao:
        linhas.append(f"📌 *Situação:* {situacao}")
    if logradouro:
        linhas.append(f"📍 *Endereço:* {logradouro}, {numero} — {municipio}/{uf}")
    if email:
        linhas.append(f"📧 *E-mail:* {email}")
    if telefone1:
        linhas.append(f"📞 *Telefone:* {telefone1}")
    return "\n".join(linhas)


# ---------------------------------------------------------------------------
# Leitura e gravação do estado no banco
# ---------------------------------------------------------------------------

def _get_fluxo(conversa_id: str) -> dict:
    res = supabase.table("conversas").select("metadata").eq("id", conversa_id).single().execute()
    metadata = (res.data or {}).get("metadata") or {}
    return metadata.get("empreg_fluxo", {})


def _set_fluxo(conversa_id: str, fluxo: dict):
    res = supabase.table("conversas").select("metadata").eq("id", conversa_id).single().execute()
    metadata = (res.data or {}).get("metadata") or {}
    metadata["empreg_fluxo"] = fluxo
    supabase.table("conversas").update({"metadata": metadata}).eq("id", conversa_id).execute()


_GET_FLUXO_SYNC = _get_fluxo
_SET_FLUXO_SYNC = _set_fluxo
_ULTIMA_MENSAGEM_BOT_SYNC = _ultima_mensagem_bot
_FLUXO_LOCKS: dict[tuple[asyncio.AbstractEventLoop, str], asyncio.Lock] = {}
_FLUXO_LOCKS_GUARD = threading.Lock()
_FLUXO_LOCKS_HELD: contextvars.ContextVar[frozenset[str]] = contextvars.ContextVar(
    "empreg_fluxo_locks_held",
    default=frozenset(),
)


async def _obter_fluxo_lock(conversa_id: str) -> asyncio.Lock:
    key = (asyncio.get_running_loop(), conversa_id)
    with _FLUXO_LOCKS_GUARD:
        lock = _FLUXO_LOCKS.get(key)
        if lock is None:
            lock = asyncio.Lock()
            _FLUXO_LOCKS[key] = lock
        return lock


@asynccontextmanager
async def _fluxo_lock_context(conversa_id: str):
    if not conversa_id:
        yield
        return

    held = _FLUXO_LOCKS_HELD.get()
    if conversa_id in held:
        yield
        return

    lock = await _obter_fluxo_lock(conversa_id)
    await lock.acquire()
    token = _FLUXO_LOCKS_HELD.set(held | {conversa_id})
    try:
        yield
    finally:
        _FLUXO_LOCKS_HELD.reset(token)
        lock.release()


def _supabase_mockado_em_teste() -> bool:
    return isinstance(supabase, _EmptySupabaseClient) or type(supabase).__module__.startswith("unittest.mock")


async def _supabase_to_thread(fn):
    if _supabase_mockado_em_teste():
        return fn()
    return await asyncio.to_thread(fn)


# S-EMP-FSL-01: interruptor do fluxo do candidato 100% no WhatsApp (sem link), guardado em
# `system_config.chave='empreg_fluxo_sem_link'` e controlado pelo menu Developer. Só valores
# EXPLICITAMENTE verdadeiros ligam o fluxo — assim "True", "0", " false ", vazio ou qualquer
# lixo caem no comportamento de hoje (link). A tela genérica de configurações do portal expõe
# esta linha como campo de texto livre, então a tolerância aqui é a proteção contra "ligar sem
# querer".
_FLUXO_SEM_LINK_CHAVE = "empreg_fluxo_sem_link"
_FLUXO_SEM_LINK_VALORES_LIGADOS = {"true", "1", "on", "sim"}


async def _fluxo_sem_link_ativo(*, fail_default: bool = False) -> bool:
    """Lê o flag do fluxo sem link (S-EMP-FSL-01). Ausência da linha ou valor que não seja
    explicitamente verdadeiro sempre retorna ``False`` (fluxo do link, o de hoje) — só o
    comportamento em ERRO de leitura é configurável via `fail_default`:

    - **Fail-closed (`fail_default=False`, padrão)** — usado nos pontos que decidem se uma
      candidatura NOVA entra no chat (`_finalizar_candidatura_self`, `oferta_banco_idade_fsl`):
      uma falha transiente aqui só faz cair no link, o caminho já provado — sem prejuízo real.
    - **Fail-open (`fail_default=True`)** — usado no guard de rollback (S-EMP-FSL-08,
      `_processar_mensagem_empregabilidade_locked`), que decide se REINICIA uma conversa **já em
      andamento** no chat. Reusar fail-closed aqui teria uma consequência bem mais séria que nos
      outros pontos: uma falha transiente de leitura seria lida como "botão desligado" por
      engano, descartando nome/data/PCD já coletados sem o admin ter desligado nada de verdade.
      Fail-open assume "ainda ligado" em caso de erro — o pior caso vira "não reiniciou desta
      vez", não "perdeu o progresso à toa" (achado do @qa no gate desta story).

    Nunca levanta exceção — é chamada no caminho quente de cada conversa e não pode derrubar o
    processamento."""
    try:
        def _query():
            return (
                supabase.table("system_config")
                .select("valor")
                .eq("chave", _FLUXO_SEM_LINK_CHAVE)
                .limit(1)
                .execute()
            )
        res = await _supabase_to_thread(_query)
        linhas = getattr(res, "data", None) or []
        if not linhas:
            return False
        valor = str(linhas[0].get("valor", "")).strip().lower()
        return valor in _FLUXO_SEM_LINK_VALORES_LIGADOS
    except Exception:
        logger.warning(
            "[fluxo-sem-link] Falha ao ler flag empreg_fluxo_sem_link; assumindo %s",
            "LIGADO (fail-open)" if fail_default else "DESLIGADO (fail-closed)",
            exc_info=True,
        )
        return fail_default


async def _get_fluxo_async(conversa_id: str) -> dict:
    if _get_fluxo is not _GET_FLUXO_SYNC or _supabase_mockado_em_teste():
        return _get_fluxo(conversa_id)
    return await asyncio.to_thread(_get_fluxo, conversa_id)


async def _set_fluxo_async(conversa_id: str, fluxo: dict, etapa_esperada: str | None = None) -> bool:
    async with _fluxo_lock_context(conversa_id):
        if etapa_esperada is not None:
            fluxo_atual = await _get_fluxo_async(conversa_id)
            if fluxo_atual.get("etapa") != etapa_esperada:
                logger.info(
                    "[empreg-fluxo-lock] Escrita ignorada por etapa divergente",
                    extra={
                        "conversa_id": conversa_id,
                        "etapa_esperada": etapa_esperada,
                        "etapa_atual": fluxo_atual.get("etapa"),
                    },
                )
                return False
        if _set_fluxo is not _SET_FLUXO_SYNC or _supabase_mockado_em_teste():
            _set_fluxo(conversa_id, fluxo)
            return True
        await asyncio.to_thread(_set_fluxo, conversa_id, fluxo)
        return True


def _parse_timestamp_pg(valor: str | None):
    """Parseia o formato de timestamp que o PostgREST devolve (ex.
    "2026-08-28 22:17:26.481904+00") — `datetime.fromisoformat` do Python 3.11+ já lida com o
    offset de 2 dígitos sem `:`, só normaliza o `Z` (não usado pelo Supabase, mas por segurança)."""
    if not valor:
        return None
    from datetime import datetime  # noqa: PLC0415 — import local, mesmo padrão já usado no arquivo
    try:
        return datetime.fromisoformat(valor.replace("Z", "+00:00"))
    except (ValueError, TypeError):
        return None


# S-ATD-02: marcador de "a conversa não tem nenhuma interação anterior registrada, nem em
# `mensagens` nem em `mensagens_arquivo`". Diferente de `None`, que significa "não deu para saber"
# (erro de consulta) e nunca dispara reset.
_SEM_INTERACAO_ANTERIOR = object()
# Quantas linhas recentes de `mensagens` olhar para achar a última resposta antes da rajada atual.
_LIMITE_LINHAS_ULTIMA_INTERACAO = 50


def _linhas_da_consulta(res) -> list | None:
    """Devolve as linhas só quando a consulta trouxe uma lista de verdade. Qualquer outra coisa
    (erro, cliente indisponível) vira `None`, tratado como "não deu para saber"."""
    dados = getattr(res, "data", None)
    return dados if isinstance(dados, list) else None


async def _obter_ultima_interacao_anterior(conversa_id: str):
    """Momento da última interação ANTERIOR à mensagem que está sendo processada, para medir quanto
    tempo a conversa ficou parada (S-EMP-AUD-033). `conversas.ultima_mensagem_em` é sempre nula
    neste canal, por isso a conta é feita em cima das mensagens.

    A mensagem atual já foi gravada antes deste handler rodar (`meta_adapter_inbound.py`, bloco
    "DB C"), e o debounce de 10s grava cada mensagem de uma rajada na chegada mas só despacha a
    última. Por isso a referência é a última mensagem que NÃO é do lead (resposta do bot ou da
    atendente) antes da sequência atual de mensagens do lead (S-ATD-02). Medir pela penúltima
    linha, como antes, fazia um "Oi" + "bom dia" mandado em sequência nunca resetar.

    S-ATD-02 (AC4): a limpeza diária apaga de `mensagens` o que tem mais de 60 dias (a cópia fica
    em `mensagens_arquivo`). Quando a referência não está mais em `mensagens`, busca no arquivo.

    Retorna o `datetime`, `_SEM_INTERACAO_ANTERIOR` (nenhuma resposta registrada nas duas tabelas)
    ou `None` (consulta falhou: não reseta nada)."""
    def _query_recentes():
        return (
            supabase.table("mensagens")
            .select("created_at, remetente")
            .eq("conversa_id", conversa_id)
            .order("created_at", desc=True)
            .limit(_LIMITE_LINHAS_ULTIMA_INTERACAO)
            .execute()
        )
    try:
        linhas = _linhas_da_consulta(await _supabase_to_thread(_query_recentes))
    except Exception as exc:  # noqa: BLE001 — sem a referência, o certo é não resetar
        logger.warning("[inatividade] falha ao ler mensagens da conversa %s: %s", conversa_id, exc)
        return None
    if linhas is None:
        return None

    # A 1ª linha é a mensagem atual. Pula também as outras mensagens do lead da mesma rajada.
    for linha in linhas[1:]:
        if linha.get("remetente") != "lead":
            return _parse_timestamp_pg(linha.get("created_at"))

    if len(linhas) >= _LIMITE_LINHAS_ULTIMA_INTERACAO:
        # Sequência longa só de mensagens do lead: usa a mais antiga lida como referência.
        return _parse_timestamp_pg(linhas[-1].get("created_at"))

    mais_antiga_lida = linhas[-1].get("created_at") if linhas else None

    def _query_arquivo():
        consulta = (
            supabase.table("mensagens_arquivo")
            .select("created_at")
            .eq("conversa_id", conversa_id)
            .eq("origem", "mensagens")
            .neq("remetente", "lead")
        )
        if mais_antiga_lida:
            consulta = consulta.lt("created_at", mais_antiga_lida)
        return consulta.order("created_at", desc=True).limit(1).execute()
    try:
        linhas_arquivo = _linhas_da_consulta(await _supabase_to_thread(_query_arquivo))
    except Exception as exc:  # noqa: BLE001
        logger.warning("[inatividade] falha ao ler mensagens_arquivo da conversa %s: %s", conversa_id, exc)
        return None
    if linhas_arquivo is None:
        return None
    if linhas_arquivo:
        return _parse_timestamp_pg(linhas_arquivo[0].get("created_at"))
    return _SEM_INTERACAO_ANTERIOR


def _limiar_inatividade_horas(fluxo: dict, etapa: str, agora_ts: float | None = None) -> float | None:
    """S-ATD-02 (AC1, AC2): quantas horas parada a etapa aguenta antes de expirar. `None` = a
    etapa está protegida agora e não expira. Toda etapa não protegida usa
    `_LIMIAR_INATIVIDADE_HORAS`, inclusive etapas que ainda não existem."""
    agora_ts = time.time() if agora_ts is None else agora_ts
    if etapa == "confirmando_presenca_telefone":
        return None
    # Formulário já preenchido, confirmação ainda não entregue: a próxima mensagem cai no handler
    # da etapa, que entrega a confirmação e segue (impacto previsto no AC2 da S-ATD-02).
    if any(fluxo.get(m) for m in _MARCADORES_CONFIRMACAO_PENDENTE.get(etapa, ())):
        return None
    if etapa == "aguardando_confirmacao_candidatura":
        if _link_candidatura_ainda_valido(fluxo.get("link_candidatura", "")):
            return None
        return _LIMIAR_INATIVIDADE_HORAS
    if etapa in _ETAPAS_RETORNO_FORMULARIO:
        exp = fluxo.get("link_formulario_exp")
        try:
            exp = int(exp) if exp is not None else None
        except (TypeError, ValueError):
            exp = None
        if exp is None:
            # Conversa que já estava nesta etapa antes de o `exp` passar a ser gravado: conta as
            # 48h do link a partir da última interação.
            return _TTL_LINK_FORMULARIO_HORAS
        if exp > agora_ts:
            return None
        return _LIMIAR_INATIVIDADE_HORAS
    return _LIMIAR_INATIVIDADE_HORAS


def _inatividade_venceu(fluxo: dict, etapa: str, ultima_interacao, agora=None) -> bool:
    """S-ATD-02: decide se a etapa salva expirou. Sem etapa não há o que resetar (AC3). Sem
    nenhuma interação anterior registrada, a etapa é tratada como vencida (AC4). Se a consulta
    falhou (`None`), não reseta."""
    from datetime import datetime, timedelta, timezone  # noqa: PLC0415
    if not etapa:
        return False
    agora = agora or datetime.now(timezone.utc)
    limiar = _limiar_inatividade_horas(fluxo, etapa, agora.timestamp())
    if limiar is None:
        return False
    if ultima_interacao is _SEM_INTERACAO_ANTERIOR:
        return True
    if ultima_interacao is None:
        return False
    if ultima_interacao.tzinfo is None:
        ultima_interacao = ultima_interacao.replace(tzinfo=timezone.utc)
    return (agora - ultima_interacao) > timedelta(hours=limiar)


def _resetar_fluxo_por_inatividade(fluxo: dict) -> dict:
    """S-ATD-02 (AC6, AC7): estado da conversa depois de expirar por inatividade.

    - Empresa já identificada (`empresa_id`): continua reconhecida e volta para o menu dela.
    - Público e candidato: vão para `menu_inicial`, SEM `perfil` (com `perfil` a mensagem seria
      roteada para `_processar_publico`/`_processar_candidato` antes do menu). Mantém só os dados
      que aceleram uma próxima candidatura."""
    if fluxo.get("empresa_id"):
        return _fluxo_menu_empresa(fluxo)
    return _fluxo_menu_inicial(fluxo)


def _normalizar_texto_curto(texto: str) -> str:
    sem_acento = "".join(
        c for c in unicodedata.normalize("NFKD", (texto or "").lower())
        if not unicodedata.combining(c)
    )
    return " ".join(re.sub(r"[^a-z0-9]+", " ", sem_acento).split())


def _comando_menu(texto: str) -> tuple[bool, str | None]:
    """S-ATD-03 (AC1, AC2): diz se a mensagem é o comando "menu" (com variações) e devolve o número
    de opção que veio junto, se houver ("menu 3" → (True, "3"))."""
    normalizado = _normalizar_texto_curto(texto)
    if not normalizado or len(normalizado.split()) > _MAX_PALAVRAS_COMANDO_MENU:
        return False, None
    m = _REGEX_COMANDO_MENU.match(normalizado)
    if not m:
        return False, None
    return True, m.group(1)


def _fluxo_menu_inicial(fluxo: dict | None = None) -> dict:
    """Estado de quem acabou de receber o menu geral: espera a opção em `menu_inicial`, SEM
    `perfil` (com `perfil`, a resposta seria roteada para `_processar_publico`/`_candidato` antes
    do menu). Mantém só os dados que aceleram uma próxima candidatura."""
    novo = {"etapa": "menu_inicial"}
    for campo in _CAMPOS_PRESERVADOS_RESET_PUBLICO:
        if campo in (fluxo or {}):
            novo[campo] = fluxo[campo]
    return novo


def _fluxo_menu_empresa(fluxo: dict) -> dict:
    """Estado da empresa identificada que acabou de receber o menu dela. O vínculo nunca é
    descartado (`_set_fluxo` substitui o estado inteiro)."""
    novo = {"perfil": "empresa", "etapa": "menu_empresa_acoes"}
    for campo in _CAMPOS_VINCULO_EMPRESA:
        if fluxo.get(campo) is not None:
            novo[campo] = fluxo[campo]
    return novo


def _eh_saudacao(texto: str) -> bool:
    """S-ATD-02 (AC7): a mensagem é só uma saudação curta ("oi", "olá", "bom dia", "boa tarde",
    "boa noite", "???" e variações), sem nenhum pedido junto. "Bom dia, quero ver vagas" NÃO é
    saudação: segue para o menu processar o pedido. Reaproveitada pela S-ATD-10."""
    bruto = (texto or "").strip()
    if not bruto:
        return False
    normalizado = _normalizar_texto_curto(bruto)
    if not normalizado:
        # Só pontuação: "???" conta como saudação; emoji ou figurinha sozinhos, não.
        return "?" in bruto
    if len(normalizado.split()) > 6:
        return False
    return bool(_REGEX_SAUDACAO.match(normalizado))


async def _ultima_mensagem_bot_async(conversa_id: str) -> str | None:
    if _ultima_mensagem_bot is not _ULTIMA_MENSAGEM_BOT_SYNC or _supabase_mockado_em_teste():
        return _ultima_mensagem_bot(conversa_id)
    return await asyncio.to_thread(_ultima_mensagem_bot, conversa_id)


_MSG_TRANSBORDO_FALHOU = (
    "Tentei acionar nossa equipe agora, mas não consegui confirmar o encaminhamento automático. "
    "Por favor, tente novamente em alguns minutos ou procure a equipe do CUCA pelo canal oficial."
)

# S-EMP-AUD-040: mensagens aprovadas pelo Junior (2026-09-05) — implementação literal, ver
# Change Log da story. Não reescrever sem nova decisão dele.
_MSG_FORA_HORARIO_ATENDIMENTO = (
    "No momento nossa equipe não está disponível. 🕐\n"
    "O atendimento humano funciona de *segunda a sexta, das 08:00 às 17:00*.\n\n"
    "Assim que abrirmos, é só chamar aqui que a gente te atende!\n"
    "Enquanto isso, posso te ajudar com mais alguma coisa por aqui? 😊"
)
_MSG_FORA_HORARIO_ENCERRAMENTO = (
    "Combinado! Qualquer coisa é só me chamar — vou estar por aqui. 🤝\n"
    "Tenha um ótimo dia!"
)


def _dentro_horario_atendimento(agora=None) -> bool:
    """S-EMP-AUD-040: janela de atendimento humano do Emprega+ — Segunda a sexta, 08:00 às
    16:59 (`-03:00`, São Paulo/Fortaleza; às 17:00 em ponto já é fora — registrado de propósito
    pra não virar achado de @qa). Sábado e domingo sempre fora. Feriado em dia útil NÃO é
    tratado — decisão explícita do Junior (05/09): cai normalmente no transbordo, dentro do
    horário.

    Janela FIXA no código, não em `configuracoes` — decisão do Junior: nenhuma mudança de
    comportamento pode valer em tempo real, só com redeploy do worker.

    `agora` injetável só para teste (relógio congelado); em produção sempre `None`, usa o
    instante real. O container roda em UTC (migration
    `20260827161500_s_wm_68_cron_expirar_anexos.sql` já documenta "04:00 UTC = 01:00 BRT") —
    sem o fuso explícito abaixo, o gate ficaria 3h deslocado. Um `agora` sem tzinfo é tratado
    como UTC, mesmo padrão já usado em `_obter_ultima_interacao_anterior`/inatividade
    (S-EMP-AUD-033)."""
    from datetime import datetime, timedelta, timezone  # noqa: PLC0415
    tz_atendimento = timezone(timedelta(hours=-3))  # -03:00 (São Paulo/Fortaleza, sem DST desde 2019)
    momento = agora if agora is not None else datetime.now(timezone.utc)
    if momento.tzinfo is None:
        momento = momento.replace(tzinfo=timezone.utc)
    momento_local = momento.astimezone(tz_atendimento)
    if momento_local.weekday() >= 5:  # 5=sábado, 6=domingo
        return False
    minutos_do_dia = momento_local.hour * 60 + momento_local.minute
    return 8 * 60 <= minutos_do_dia < 17 * 60


async def _acionar_transbordo_empregabilidade(
    *,
    conversa_id: str,
    unidade_cuca: str | None,
    instance_name: str,
    token: str,
    phone: str,
    lead_id: str,
    motivo: str,
    mensagem_sucesso: str,
    metadata_update: dict | None = None,
    reset_fluxo: bool = False,
) -> bool:
    """Aciona handover real antes de prometer atendimento humano ao lead.

    S-EMP-AUD-040: fora do horário de atendimento, NÃO marca `awaiting_human` nem notifica o
    transbordo — a IA segue ativa, a conversa não é parqueada. Avisa o horário, oferece ajudar
    em outro assunto e grava a etapa `fora_horario_aguardando_assunto` pra continuar o diálogo
    na próxima mensagem (ver `_processar_mensagem_empregabilidade_locked`). Nenhum dos 7 call
    sites precisa mudar — o gate entra aqui, no único funil voltado ao lead."""
    if not _dentro_horario_atendimento():
        fluxo_atual = await _get_fluxo_async(conversa_id)

        def _persistir_metadata_fora_horario():
            # `metadata_update` (ex.: limpar `ultima_intencao` do SQS-40) precisa ser persistido
            # mesmo fora do horário — sem isso, o campo lido no início do roteador continuaria
            # "duvida" e a PRÓXIMA mensagem do lead re-entraria neste mesmo caminho de novo,
            # nunca alcançando a etapa nova (achado @dev durante a implementação).
            if metadata_update is not None:
                supabase.table("conversas").update({"metadata": metadata_update}).eq("id", conversa_id).execute()

        await _supabase_to_thread(_persistir_metadata_fora_horario)
        await _set_fluxo_async(conversa_id, {
            "_fora_horario_contexto": {
                "etapa_anterior": fluxo_atual.get("etapa", ""),
                "fluxo_anterior": fluxo_atual,
            },
            "perfil": fluxo_atual.get("perfil"),
            "etapa": "fora_horario_aguardando_assunto",
        })
        await _enviar(
            instance_name, token, phone, _MSG_FORA_HORARIO_ATENDIMENTO,
            conversa_id=conversa_id, lead_id=lead_id,
        )
        logger.info(
            "[handover] %s",
            {"event": "handover_fora_horario", "telefone": phone[:6] + "****",
             "conversa_id": conversa_id, "unidade_cuca": unidade_cuca, "motivo": motivo},
        )
        return True

    status_humano_marcado = False
    try:
        def _marcar_conversa_humana():
            if metadata_update is not None:
                supabase.table("conversas").update({"metadata": metadata_update}).eq("id", conversa_id).execute()
            supabase.table("conversas").update(
                {"status": "awaiting_human", "updated_at": "now()"}
            ).eq("id", conversa_id).execute()

        await _supabase_to_thread(_marcar_conversa_humana)
        status_humano_marcado = True
        from meta_adapter_inbound import _notificar_transbordo  # noqa: PLC0415
        notificado = await _notificar_transbordo(
            conversa_id, "Empregabilidade", unidade_cuca or None, instance_name, phone
        )
        if notificado is False:
            raise RuntimeError("notificacao_transbordo_nao_enviada")
        if reset_fluxo:
            await _set_fluxo_async(conversa_id, {})
    except Exception:
        logger.error(
            "[handover] Falha ao acionar transbordo de Empregabilidade",
            extra={
                "conversa_id": conversa_id,
                "unidade_cuca": unidade_cuca,
                "motivo": motivo,
                "telefone": phone[:6] + "****",
            },
            exc_info=True,
        )
        if status_humano_marcado:
            try:
                def _restaurar_conversa_ativa():
                    supabase.table("conversas").update(
                        {"status": "ativa", "updated_at": "now()"}
                    ).eq("id", conversa_id).execute()

                await _supabase_to_thread(_restaurar_conversa_ativa)
            except Exception:
                logger.error(
                    "[handover] Falha ao reverter status de transbordo de Empregabilidade",
                    extra={
                        "conversa_id": conversa_id,
                        "unidade_cuca": unidade_cuca,
                        "motivo": motivo,
                        "telefone": phone[:6] + "****",
                    },
                    exc_info=True,
                )
        await _enviar(
            instance_name, token, phone, _MSG_TRANSBORDO_FALHOU,
            conversa_id=conversa_id, lead_id=lead_id,
        )
        return False

    await _enviar(
        instance_name, token, phone, mensagem_sucesso,
        conversa_id=conversa_id, lead_id=lead_id,
    )
    logger.info(
        "[handover] %s",
        {"event": "handover_requested", "telefone": phone[:6] + "****",
         "conversa_id": conversa_id, "unidade_cuca": unidade_cuca, "motivo": motivo},
    )
    return True


async def _log_intencao_async(conversa_id: str, intencao: str) -> None:
    if (
        ("_LOG_INTENCAO_SYNC" in globals() and _log_intencao is not _LOG_INTENCAO_SYNC)
        or _supabase_mockado_em_teste()
    ):
        _log_intencao(conversa_id, intencao)
        return
    await asyncio.to_thread(_log_intencao, conversa_id, intencao)


def _quer_encerrar(texto: str) -> bool:
    t = texto.strip().lower()
    if t in _PALAVRAS_ENCERRAR:
        return True

    matches = [
        p for p in _PALAVRAS_ENCERRAR
        if re.search(rf"(?<!\w){re.escape(p)}(?!\w)", t)
    ]
    if not matches:
        return False

    resto = t
    for p in matches:
        resto = re.sub(rf"(?<!\w){re.escape(p)}(?!\w)", " ", resto)
    resto = re.sub(r"[^\wÀ-ÿ]+", " ", resto).strip()
    if not resto:
        return True
    if any(re.search(rf"(?<!\w){neg}(?!\w)", resto) for neg in ("não", "nao")):
        return False

    palavras_apoio = {
        "muito", "por", "favor", "pfv", "pf", "porfavor", "ok", "ta", "tá",
        "certo", "beleza", "blz", "so", "só", "isso", "era", "eu", "quero",
        "queria", "gostaria", "de",
    }
    return all(p in palavras_apoio for p in resto.split())


def _quer_encerrar_fora_horario(texto: str) -> bool:
    """S-EMP-AUD-040: a etapa `fora_horario_aguardando_assunto` pergunta um yes/no fechado
    ("posso te ajudar com mais alguma coisa?"). `_quer_encerrar` (acima) foi desenhada pra
    despedida em texto livre em qualquer etapa e comprovadamente NÃO cobre respostas curtas
    isoladas comuns numa pergunta fechada — verificado durante a implementação:
    `_quer_encerrar("não")`, `_quer_encerrar("nada")` e `_quer_encerrar("pode encerrar")`
    retornam `False`, embora a story cite as três como negação esperada (AC4).
    `_NEGATIVO_FORA_HORARIO_CURTO` cobre esse caso curto (normalizando pontuação final);
    `_quer_encerrar` como fallback continua cobrindo despedidas mais elaboradas ("era só isso",
    "obrigado")."""
    t_norm = re.sub(r"[!.]+$", "", texto.strip().lower()).strip()
    if t_norm in _NEGATIVO_FORA_HORARIO_CURTO:
        return True
    return _quer_encerrar(texto)


def _tem_palavra_encerramento(texto: str) -> bool:
    t = texto.strip().lower()
    return any(
        re.search(rf"(?<!\w){re.escape(p)}(?!\w)", t)
        for p in _PALAVRAS_ENCERRAR
    )


# ---------------------------------------------------------------------------
# S-EMP-AUD-043 — Guarda: pergunta sobre o assunto não é `quer_sair`
# ---------------------------------------------------------------------------

# Caso real de produção (05/09/2026): "Tem previsão pra abrir?", depois de uma oferta de
# sim/não ("Você se interessa em deixar seu currículo no Banco de Talentos?"), foi classificado
# como quer_sair=true pelo classificador semântico (`avaliar_mensagem_contextual`) — o prompt lê
# "negativa de continuar" contra uma pergunta de sim/não como sinal de saída, mas a lead só
# queria saber mais sobre o assunto. Guarda determinística e barata (Step 2, abordagem (a) da
# story): formato de pergunta sobre o assunto não deve encerrar. Não filtra despedida direta sem
# formato de pergunta ("tchau", "não quero mais") — essas nunca batem no padrão abaixo e seguem
# encerrando como hoje (AC3).
_PADRAO_PERGUNTA_ASSUNTO = re.compile(
    r"\?\s*$"
    r"|^(tem|quando|qual|quais|quanto|quantos|quantas|quem|onde|como|"
    r"por que|porque|pra que|posso|dá pra|da pra|tem como|é possível|e possivel)\b",
    re.IGNORECASE,
)
# Mas uma pergunta que já é sobre ENCERRAR/PARAR/SAIR/CANCELAR continua válida como saída —
# "posso encerrar?" e "dá pra parar por aqui?" não podem ficar presos por causa desta guarda
# (AC4). `\bencerr` sem `\b` final de propósito: cobre "encerrar"/"encerro"/"encerra" etc.
_PADRAO_PERGUNTA_DE_SAIDA = re.compile(r"\bencerr|\bparar\b|\bsair\b|\bcancelar\b", re.IGNORECASE)


def _pergunta_generica_nao_e_saida(texto: str) -> bool:
    """True quando o texto tem formato de pergunta sobre o assunto original (não deve ser lido
    como `quer_sair`), False quando não parece pergunta, texto vazio, ou quando a própria
    pergunta já é sobre sair/encerrar (aí `quer_sair` continua valendo — AC4)."""
    t = texto.strip().lower()
    if not t or not _PADRAO_PERGUNTA_ASSUNTO.search(t):
        return False
    return not _PADRAO_PERGUNTA_DE_SAIDA.search(t)


# ---------------------------------------------------------------------------
# Encerramento padronizado
# ---------------------------------------------------------------------------

async def _encerrar_fluxo(
    conversa_id: str,
    instance_name: str,
    token: str,
    phone: str,
    perfil: str,
    mensagem_customizada: str | None = None,
):
    """Envia despedida contextualizada, limpa estado e encerra a conversa.

    S-EMP-AUD-029: `mensagem_customizada` permite substituir a despedida
    genérica em contextos onde ela soa como se a recusa não tivesse sido
    ouvida (ex.: desistir de uma convocação de seleção) — opcional, não
    muda nenhum call site existente que não passar o parâmetro."""
    if mensagem_customizada:
        msg = mensagem_customizada
    elif perfil == "empresa":
        msg = (
            "Tudo certo! Quando precisar criar uma nova vaga ou acompanhar candidatos, "
            "é só nos enviar uma mensagem. 👷\n\nAté logo!"
        )
    else:
        msg = (
            "Boa sorte! Fique de olho nas mensagens da equipe CUCA. 🤝\n\n"
            "Se precisar de mais alguma coisa, é só chamar. Até logo! 👋"
        )
    await _enviar(instance_name, token, phone, msg, conversa_id=conversa_id)
    await _set_fluxo_async(conversa_id, {})


async def _mostrar_menu_opcoes(
    instance_name: str,
    token: str,
    phone: str,
    conversa_id: str,
    lead_id: str,
    intro: str = "Escolha uma das opções:",
) -> None:
    """Menu numérico de 5 opções, reutilizado pelo branch `ambiguo` de
    `_rotear_por_intencao`, pelo bypass global de "menu" e pelo fallback de
    `menu_inicial` — S-WM-20 Task 5 (ajuste 2): antes cada um tinha seu
    próprio texto ligeiramente diferente (ou nenhum), causando comportamento
    inconsistente ("menu" pulava direto pra vagas em vez de reabrir a escolha).
    `intro` permite variar a frase de abertura (ex.: saudação de boas-vindas
    na 1ª interação vs. "não entendi" numa mensagem ambígua repetida).

    S-EMP-AUD-025: copy reescrita a pedido do Junior — separa visualmente a
    opção 1 (único caminho de empresa) do resto (candidato), com uma linha em
    branco extra entre elas (em vez do separador de traços original, que
    quebra estranho em tela pequena de celular)."""
    await _enviar(
        instance_name, token, phone,
        f"{intro}\n\n"
        "1️⃣ *Sou Empresa* — Quero divulgar uma vaga ou marcar seleção\n\n\n"
        "2️⃣ *Verificar como esta minha candidatura* - Quero acompanhar minha candidatura\n\n"
        "3️⃣ *Ver Vagas Abertas* — Quero ver vagas abertas\n\n"
        "4️⃣ *Enviar Currículo Banco de Talentos* — Quero deixar meu currículo (arquivo pronto) para futuras oportunidades\n\n"
        "5️⃣ *Criar meu Currículo agora* — Não tenho currículo pronto, quero montar um pelo celular\n\n"
        "Digite *1*, *2*, *3*, *4* ou *5*, ou simplesmente me conte o que você precisa.",
        conversa_id=conversa_id, lead_id=lead_id,
    )


# ---------------------------------------------------------------------------
# S-WM-20 Task 5 — Escape hatch híbrido: parser determinístico primeiro,
# classificador semântico só quando o parser falha. Ver Change Log da story
# para o raciocínio completo (chamar o LLM em toda etapa, incluindo campos de
# DADO como nome/e-mail/CNPJ válidos, arriscaria classificar mal um valor
# correto e tirar o usuário de um estado onde ele já estava certo).
# ---------------------------------------------------------------------------

async def _escape_semantico_ou_none(
    texto: str,
    perfil: str,
    etapa: str,
    conversa_id: str,
    phone: str,
    instance_name: str,
    token: str,
    lead_id: str,
    unidade_cuca: str = "",
) -> bool:
    """Chama o classificador semântico quando o parser determinístico da etapa
    atual já falhou. Retorna True se tratou a mensagem (quer_sair encerra;
    mudou_de_assunto reroteia) — o chamador deve dar `return` em seguida.
    Retorna False se o classificador também não teve sinal claro (ambíguo) —
    o chamador mantém o comportamento original de pedir de novo."""
    from intencao_detector import avaliar_mensagem_contextual  # noqa: PLC0415
    sem = await avaliar_mensagem_contextual(
        texto, perfil=perfil, etapa=etapa, ultima_msg_bot=await _ultima_mensagem_bot_async(conversa_id),
    )
    if sem.get("quer_atendente_humano"):
        await _acionar_transbordo_empregabilidade(
            conversa_id=conversa_id, unidade_cuca=unidade_cuca,
            instance_name=instance_name, token=token, phone=phone, lead_id=lead_id,
            motivo="pedido_atendente_humano",
            mensagem_sucesso="Sua solicitação foi registrada. Em breve você será atendido por nossa equipe.",
        )
        return True
    if sem.get("quer_voltar") and etapa in _ETAPA_ANTERIOR:
        fluxo = await _get_fluxo_async(conversa_id)
        if await _voltar_etapa_publico(
            fluxo=fluxo, etapa=etapa, conversa_id=conversa_id,
            instance_name=instance_name, token=token, phone=phone, lead_id=lead_id,
        ):
            return True
    # S-EMP-AUD-043: pergunta sobre o assunto original ("tem previsão pra abrir?") não é lida
    # como despedida — cai pro comportamento de "sem sinal claro" abaixo, que cada chamador já
    # trata (a maioria pede de novo; `oferta_banco_talentos` tem tratamento próprio, ver ali).
    if sem["quer_sair"] and not _pergunta_generica_nao_e_saida(texto):
        await _encerrar_fluxo(conversa_id, instance_name, token, phone, perfil)
        return True
    if sem["mudou_de_assunto"] and sem["intencao"] != "ambiguo":
        # S-WM-20 Task 5 (ajuste 3): antes reroteava direto e em silêncio
        # (`_rotear_por_intencao` já mandava a 1ª mensagem da rota nova, sem
        # nenhum "percebi que você mudou de assunto, é isso?"). Agora
        # pergunta e só reroteia de fato depois da confirmação — ver
        # `confirmando_troca_rota` em `processar_mensagem_empregabilidade`.
        await _perguntar_confirmacao_troca_rota(
            sem, conversa_id, phone, instance_name, token, lead_id, unidade_cuca,
        )
        return True
    return False


def _fluxo_sem_falhas_atendente(fluxo: dict) -> dict:
    return {
        k: v for k, v in fluxo.items()
        if k not in {
            "falhas_atendente_etapa",
            "falhas_atendente_nome_etapa",
            "_oferta_atendente_contexto",
        }
    }


async def _registrar_falha_e_oferecer_atendente(
    *,
    fluxo: dict,
    etapa: str,
    conversa_id: str,
    instance_name: str,
    token: str,
    phone: str,
    lead_id: str,
) -> bool:
    if etapa not in _ETAPAS_OFERTA_ATENDENTE:
        return False

    etapa_contador = fluxo.get("falhas_atendente_nome_etapa")
    falhas = int(fluxo.get("falhas_atendente_etapa") or 0)
    falhas = falhas + 1 if etapa_contador == etapa else 1

    fluxo_base = _fluxo_sem_falhas_atendente({**fluxo, "etapa": etapa})
    if falhas >= _LIMIAR_FALHAS_OFERTA_ATENDENTE:
        await _enviar(
            instance_name, token, phone,
            "Percebi que não consegui te ajudar por aqui. Quer que eu chame um atendente da nossa equipe "
            "para continuar o atendimento? "
            "Responda *sim* ou *não*.",
            conversa_id=conversa_id, lead_id=lead_id,
        )
        await _set_fluxo_async(conversa_id, {
            "perfil": "publico",
            "etapa": "oferecendo_atendente_humano",
            "_oferta_atendente_contexto": {
                "etapa_anterior": etapa,
                "fluxo_anterior": fluxo_base,
            },
        })
        return True

    await _set_fluxo_async(conversa_id, {
        **fluxo,
        "falhas_atendente_nome_etapa": etapa,
        "falhas_atendente_etapa": falhas,
    })
    return False


def _limpar_campos_navegacao_publico(fluxo: dict, *, manter_categoria: bool = True) -> dict:
    novo = _fluxo_sem_falhas_atendente(fluxo)
    for key in (
        "mapa_vagas",
        "ultima_vaga_id",
        "_vagas_meta",
        "vaga_id_selecionada",
        "cargos_disponiveis",
        "cargos_escolhidos",
        "unidade_id_escolhida",
        "unidades_opcoes",
    ):
        novo.pop(key, None)
    if not manter_categoria:
        novo.pop("categoria_escolhida", None)
    return novo


# ---------------------------------------------------------------------------
# S-EMP-AUD-023 (Vaga Direta) — motor de agrupamento por cargo consolidado.
#
# Passo 1 da story: só o motor de dados (agrupar vaga_normal + selecao_evento
# por cargo, somar quantidade, resolver rótulo de unidade/tipo, ordenar
# alfabético). AINDA NÃO plugado no fluxo de conversa ao vivo — nenhuma etapa
# chama essas funções ainda. Isso é intencional: troca de comportamento real
# do candidato (substituir _mostrar_categorias) é um passo à parte, revisado
# separadamente, dado o risco MÉDIO-ALTO da story.
#
# Normalização de cargo aqui é só o pré-passo barato (seção 8.1, passo 1:
# minúsculo + trim + espaços colapsados) — a normalização via IA (passo 2 da
# seção 8.1) é escopo de um commit futuro desta mesma story.
# ---------------------------------------------------------------------------

_REGEX_UUID = re.compile(
    r"^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$"
)


def _normalizar_cargo_basico(titulo: str) -> str:
    """Pré-passo barato de normalização de cargo (seção 8.1, passo 1) — roda
    sempre, sem custo de IA. Resolve casos óbvios de maiúscula/minúscula e
    espaçamento ("Porteiro"/"porteiro"), mas NÃO resolve erro de digitação
    real (ex.: "menutenção" vs "manutenção") — isso é o passo 2 (IA), fora
    do escopo deste commit."""
    return re.sub(r"\s+", " ", (titulo or "").strip().lower())


def _resolver_nome_unidade_cuca(valor: str | None, unidades_por_id: dict[str, str]) -> str | None:
    """`unidade_cuca` mistura UUID e texto literal nos dados reais (achado
    2.4 da story) — testa se parece UUID; se sim, resolve via
    `unidades_por_id` (pré-buscado em lote pelo chamador); se não, usa o
    texto direto. None permanece None (caso "Toda a Rede", tratado pelo
    chamador). Fail-safe: UUID não encontrado no mapa cai pro próprio valor
    bruto, em vez de quebrar a listagem."""
    if not valor:
        return None
    if _REGEX_UUID.match(valor):
        return unidades_por_id.get(valor, valor)
    return valor


def _gerar_rotulo_tipo_vaga(vaga: dict, unidades_por_id: dict[str, str]) -> str:
    """Implementa as 4 regras da seção 3 (story), na ordem:
    - selecao_evento + unidade_cuca nulo → "Toda a Rede"
    - selecao_evento + unidade_cuca preenchido → nome resolvido
    - vaga_normal + unidade_destino == "global" → "Vaga individual"
    - vaga_normal + unidade_destino específica → "Vaga individual — {nome}"
    """
    tipo = vaga.get("tipo")
    if tipo == "selecao_evento":
        nome_unidade = _resolver_nome_unidade_cuca(vaga.get("unidade_cuca"), unidades_por_id)
        if not nome_unidade:
            return "Processo seletivo Cuca: Toda a Rede"
        return f"Processo seletivo Cuca: {nome_unidade}"
    # vaga_normal
    unidade_destino = vaga.get("unidade_destino") or ""
    if unidade_destino == "global" or not unidade_destino:
        return "Vaga individual"
    nome_unidade = _resolver_nome_unidade_cuca(unidade_destino, unidades_por_id)
    if not nome_unidade:
        return "Vaga individual"
    return f"Vaga individual — {nome_unidade}"


# ---------------------------------------------------------------------------
# S-EMP-AUD-023 passo 4 — normalização de cargo via IA (seção 8.1, passo 2).
# Só entra em ação pros títulos que sobram ambíguos depois do pré-passo
# barato (_normalizar_cargo_basico, passo 1) — ex.: "Auxiliar de menutenção"
# (erro de digitação real, visto em produção) não unifica com "Auxiliar de
# Manutenção" só com minúsculo/trim. Mesmo padrão de `intencao_detector.py`
# (`_chamar_gpt_contextual`): função de chamada isolada pra mock direto nos
# testes, fail-safe que nunca propaga exceção.
# ---------------------------------------------------------------------------

_TTL_CACHE_NORMALIZACAO_CARGOS_SEGUNDOS = 90
# Cache por conteúdo (seção 8.1, passo 3) — chave é hash do conjunto de
# títulos únicos de entrada, não muda entre requisições com o mesmo conjunto
# de vagas abertas (só varia quando alguém cadastra/edita/fecha vaga).
_CACHE_NORMALIZACAO_CARGOS: dict[str, tuple[float, dict[str, str]]] = {}


def _chave_cache_normalizacao_cargos(titulos_unicos: list[str]) -> str:
    conteudo = "|".join(sorted(t.strip().lower() for t in titulos_unicos))
    return hashlib.sha256(conteudo.encode()).hexdigest()


async def _chamar_ia_normalizacao_cargos(titulos_unicos: list[str]) -> dict:
    """Chamada real ao GPT-4o-mini, isolada em função própria pra permitir
    mock direto nos testes (mesmo padrão de `_chamar_gpt_contextual` em
    `intencao_detector.py`)."""
    from openai import AsyncOpenAI  # noqa: PLC0415
    client = AsyncOpenAI(api_key=os.getenv("OPENAI_API_KEY"))
    response = await client.chat.completions.create(
        model="gpt-4o-mini",
        messages=[{
            "role": "user",
            "content": (
                "Você recebe uma lista de títulos de cargo cadastrados por empresas "
                "diferentes numa plataforma de vagas de emprego no Brasil. Alguns "
                "títulos são o MESMO cargo, só com erro de digitação, abreviação "
                "(ex.: \"aux.\" = \"auxiliar\") ou variação de maiúscula/minúscula. "
                "Outros são cargos REALMENTE DIFERENTES, mesmo que compartilhem uma "
                "palavra em comum — por exemplo, \"Auxiliar de Cozinha\" e \"Auxiliar "
                "de Manutenção\" são cargos diferentes, e NÃO devem ser agrupados só "
                "por começarem com \"Auxiliar\".\n\n"
                "Agrupe SOMENTE os títulos que são claramente o mesmo cargo (erro de "
                "digitação, abreviação ou variação de caixa evidentes). NUNCA agrupe "
                "por similaridade genérica de palavra ou de categoria de trabalho.\n\n"
                "Retorne SOMENTE JSON com a chave \"grupos\": uma lista de objetos "
                "{\"canonico\": <nome de exibição escolhido>, \"membros\": [<títulos "
                "originais da lista abaixo que pertencem a esse grupo>]}. Inclua "
                "APENAS grupos com 2 ou mais membros — títulos sem nenhum outro "
                "título equivalente na lista não devem aparecer no resultado.\n\n"
                "Títulos:\n" + "\n".join(f"- {t}" for t in titulos_unicos)
            ),
        }],
        response_format={"type": "json_object"},
        temperature=0.0,
        max_tokens=800,
    )
    registrar_uso(response, feature="empregabilidade_cargos")  # PLANO-023: consumo em ai_usage_logs
    return json.loads(response.choices[0].message.content)


async def _normalizar_cargos_via_ia(titulos_unicos: list[str]) -> dict[str, str]:
    """Orquestra cache + chamada de IA + fail-safe (seção 8.1). Retorna
    `{chave_básica: nome_canônico}` só com entradas pros títulos que a IA
    de fato juntou em algum grupo de 2+ — títulos não mencionados ficam de
    fora (o chamador cai pro próprio valor básico, sem merge). Nunca propaga
    exceção: falha de IA (rede, JSON malformado, resposta vazia) cai pro
    pré-passo sem IA (passo 1), nunca trava a listagem de vagas."""
    if len(titulos_unicos) < 2:
        return {}

    chave_cache = _chave_cache_normalizacao_cargos(titulos_unicos)
    cache_hit = _CACHE_NORMALIZACAO_CARGOS.get(chave_cache)
    if cache_hit and (time.time() - cache_hit[0]) < _TTL_CACHE_NORMALIZACAO_CARGOS_SEGUNDOS:
        return cache_hit[1]

    try:
        resultado = await _chamar_ia_normalizacao_cargos(titulos_unicos)
        # Fail-safe: só aceita membro que realmente estava na lista enviada —
        # impede a IA "inventar" título fora do conjunto original.
        titulos_validos = {_normalizar_cargo_basico(t) for t in titulos_unicos}
        mapa: dict[str, str] = {}
        for grupo in (resultado.get("grupos") or []):
            canonico = (grupo.get("canonico") or "").strip()
            membros = grupo.get("membros") or []
            if not canonico or len(canonico) > 80 or len(membros) < 2:
                continue
            membros_validos = [
                str(m) for m in membros if _normalizar_cargo_basico(str(m)) in titulos_validos
            ]
            if not membros_validos:
                continue
            # Fail-safe de conteúdo: `canonico` é texto sintetizado pela IA a
            # partir de dado de empresa (não confiável) e é exibido direto pro
            # candidato — exige que compartilhe ao menos uma palavra real
            # (4+ letras) com um dos títulos originais do próprio grupo, pra
            # impedir a IA devolver um texto desconexo dos dados enviados.
            palavras_canonico = set(re.findall(r"[a-zà-ú]{4,}", canonico.lower()))
            palavras_membros = set(re.findall(r"[a-zà-ú]{4,}", " ".join(membros_validos).lower()))
            if not (palavras_canonico & palavras_membros):
                continue
            for membro in membros_validos:
                mapa[_normalizar_cargo_basico(membro)] = canonico
    except Exception as exc:
        logger.warning("[normalizacao-cargo-ia] falha, caindo pro pré-passo sem IA: %s", exc)
        return {}

    _CACHE_NORMALIZACAO_CARGOS[chave_cache] = (time.time(), mapa)
    return mapa


def _construir_cargos_consolidados(
    vagas_db: list[dict],
    cargos_ja_candidatados_por_vaga: dict[str, set],
    vagas_ja_candidatadas_sem_cargo: set,
    empresas_por_id: dict[str, str],
    unidades_por_id: dict[str, str],
    mapa_normalizacao_ia: dict[str, str] | None = None,
) -> dict:
    """Nível 1 da story: explode cada vaga em ocorrências de cargo (1 por
    `vaga_normal`, N por `cargos_lista` de `selecao_evento`), agrupa por
    cargo normalizado (pré-passo, seção 8.1), soma quantidade e monta o mapa
    numerado (`"1"`, `"2"`, ...) em ordem alfabética pelo nome de exibição
    (pergunta 2 da story).

    `mapa_normalizacao_ia` (passo 4, seção 8.1 passo 2, opcional — default
    `None` preserva o comportamento exato do passo 1): mapa
    `{chave_básica: nome_canônico}` produzido por `_normalizar_cargos_via_ia`.
    Quando um título tem entrada nesse mapa, o agrupamento usa o nome
    canônico (re-normalizado) como chave em vez da chave básica sozinha —
    isso funde erro de digitação/abreviação que o pré-passo sozinho não
    resolve (ex.: "Auxiliar de menutenção" com "Auxiliar de Manutenção").
    Títulos sem entrada no mapa continuam exatamente como no passo 1.

    Exclusão por ocorrência, não por cargo inteiro (pergunta 5 da story):
    ocorrências já candidatadas pelo lead são removidas ANTES da soma — um
    cargo só some inteiro do mapa quando TODAS as suas ocorrências já foram
    candidatadas (consequência natural: soma zero)."""
    grupos: dict[str, dict] = {}
    mapa_ia = mapa_normalizacao_ia or {}

    def _chave_e_exibicao(titulo_original: str) -> tuple[str, str]:
        chave_basica = _normalizar_cargo_basico(titulo_original)
        canonico = mapa_ia.get(chave_basica)
        if not canonico:
            return chave_basica, titulo_original
        return _normalizar_cargo_basico(canonico), canonico

    for vaga in vagas_db:
        vaga_id = vaga["id"]
        tipo = vaga.get("tipo")
        empresa_nome = empresas_por_id.get(vaga.get("empresa_id"), "")
        rotulo_tipo = _gerar_rotulo_tipo_vaga(vaga, unidades_por_id)

        if tipo == "selecao_evento":
            cargos_ja_desse_lead = cargos_ja_candidatados_por_vaga.get(vaga_id, set())
            for item in (vaga.get("cargos_lista") or []):
                titulo_original = (item.get("titulo") or "").strip()
                if not titulo_original or titulo_original in cargos_ja_desse_lead:
                    continue
                try:
                    quantidade = int(item.get("quantidade") or 0)
                except (TypeError, ValueError):
                    quantidade = 0
                chave, cargo_exibicao = _chave_e_exibicao(titulo_original)
                grupo = grupos.setdefault(chave, {
                    "cargo_exibicao": cargo_exibicao,
                    "quantidade_total": 0,
                    "ocorrencias": [],
                })
                grupo["quantidade_total"] += quantidade
                grupo["ocorrencias"].append({
                    "vaga_id": vaga_id,
                    "tipo": tipo,
                    "cargo_titulo_original": titulo_original,
                    "quantidade": quantidade,
                    "empresa_nome": empresa_nome,
                    "rotulo_tipo": rotulo_tipo,
                })
        else:  # vaga_normal
            if vaga_id in vagas_ja_candidatadas_sem_cargo:
                continue
            titulo_original = (vaga.get("titulo") or "").strip()
            if not titulo_original:
                continue
            try:
                quantidade = int(vaga.get("total_vagas") or 0)
            except (TypeError, ValueError):
                quantidade = 0
            chave, cargo_exibicao = _chave_e_exibicao(titulo_original)
            grupo = grupos.setdefault(chave, {
                "cargo_exibicao": cargo_exibicao,
                "quantidade_total": 0,
                "ocorrencias": [],
            })
            grupo["quantidade_total"] += quantidade
            grupo["ocorrencias"].append({
                "vaga_id": vaga_id,
                "tipo": tipo,
                "cargo_titulo_original": titulo_original,
                "quantidade": quantidade,
                "empresa_nome": empresa_nome,
                "rotulo_tipo": rotulo_tipo,
            })

    cargos_ordenados = sorted(grupos.values(), key=lambda g: g["cargo_exibicao"].lower())
    return {str(i): grupo for i, grupo in enumerate(cargos_ordenados, start=1)}


# ---------------------------------------------------------------------------
# S-EMP-AUD-023 passo 2 — plugagem do motor no fluxo real (Nível 1 e Nível 2).
#
# Numeração do Nível 2: CONTÍNUA entre os blocos escolhidos (não reinicia em
# 1 a cada cargo). O exemplo literal do Junior (seção 1 da story) mostra cada
# bloco reiniciando em 1 — mas isso é ambíguo pra responder por texto: se o
# lead digitar só "1" com 2 blocos abertos, não dá pra saber qual bloco ele
# quer. Decisão registrada com o Junior nesta sessão: numeração única e
# corrida ao longo de todos os blocos (bloco 1 termina em N, bloco 2 continua
# em N+1...), preservando o cabeçalho por bloco (nome do cargo) como
# separador visual — só a numeração muda do exemplo original.
# ---------------------------------------------------------------------------

async def _mostrar_cargos_consolidados(
    instance_name: str,
    token: str,
    phone: str,
    conversa_id: str,
    lead_id: str,
    mapa_cargos: dict,
) -> None:
    """Nível 1 (seção 5, regra 1/2): 1 linha por cargo consolidado, com soma
    de quantidade já calculada por `_construir_cargos_consolidados`.

    Achado do Junior (2026-08-28): quando um cargo tem só 1 ocorrência por
    trás, o Nível 2 (`_mostrar_ocorrencias_cargo`) virava um 2º passo sem
    propósito real — só repetia a mesma vaga com outra numeração, confundindo
    o lead (que reusava o número do Nível 1, inválido no Nível 2, e travava
    o fluxo — confirmado em produção: 60% dos Níveis 2 mostrados eram esse
    caso, 27,5% deles geravam confusão visível). Correção: quando só existe
    1 ocorrência, a linha do Nível 1 já mostra empresa/unidade — não sobra
    nada pra esclarecer num 2º passo (ver `listou_cargos_consolidados` no
    handler, que pula o Nível 2 quando a escolha resolve pra 1 ocorrência só).
    Cargos com 2+ ocorrências continuam com a linha resumida — o Nível 2
    continua necessário pra esses."""
    linhas = ["💼 *Vagas abertas na Rede CUCA — Escolha um ou mais cargos:*\n"]
    for k, v in mapa_cargos.items():
        qtd = v["quantidade_total"]
        linha = f"*{k}.* {v['cargo_exibicao']} — {qtd} vaga{'s' if qtd != 1 else ''}"
        ocorrencias = v.get("ocorrencias") or []
        if len(ocorrencias) == 1:
            unica = ocorrencias[0]
            linha += f" — {unica['empresa_nome']} — {unica['rotulo_tipo']}"
        linhas.append(linha)
    linhas.append(
        "\nDigite o *número* do cargo para ver as vagas.\n"
        "Digite *menu* para ver outras opções.\n"
        "Ou diga *banco de talentos* para deixar seu currículo para futuras oportunidades."
    )
    await _enviar(instance_name, token, phone, "\n".join(linhas), conversa_id=conversa_id, lead_id=lead_id)


def _construir_mapa_ocorrencias(mapa_cargos: dict, chaves_escolhidas: list[str]) -> tuple[dict, list[str]]:
    """Nível 2 (seção 5, regras 3/4): monta o mapa achatado de ocorrências,
    numerado de forma contínua entre os blocos escolhidos (ver nota acima), e
    o texto de cada bloco (cabeçalho = cargo, 1 linha por ocorrência com
    quantidade, empresa e rótulo de tipo/unidade — seção 3)."""
    mapa_ocorrencias: dict = {}
    blocos_txt: list[str] = []
    contador = 1
    for chave in chaves_escolhidas:
        grupo = mapa_cargos.get(chave)
        if not grupo:
            continue
        linhas_bloco = [f"*{grupo['cargo_exibicao']}*\n"]
        for ocorrencia in grupo["ocorrencias"]:
            num = str(contador)
            mapa_ocorrencias[num] = {**ocorrencia, "cargo_exibicao": grupo["cargo_exibicao"]}
            qtd = ocorrencia["quantidade"]
            linhas_bloco.append(
                f"*{num}.* {qtd} vaga{'s' if qtd != 1 else ''} — "
                f"{ocorrencia['empresa_nome']} — {ocorrencia['rotulo_tipo']}"
            )
            contador += 1
        linhas_bloco.append(
            "\nDigite o *número* da vaga desejada."
        )
        blocos_txt.append("\n".join(linhas_bloco))
    return mapa_ocorrencias, blocos_txt


async def _mostrar_ocorrencias_cargo(
    instance_name: str,
    token: str,
    phone: str,
    conversa_id: str,
    lead_id: str,
    mapa_cargos: dict,
    chaves_escolhidas: list[str],
) -> dict:
    mapa_ocorrencias, blocos_txt = _construir_mapa_ocorrencias(mapa_cargos, chaves_escolhidas)
    corpo = "\n\n".join(blocos_txt) + "\n\nDigite *menu* para ver outras opções."
    await _enviar(instance_name, token, phone, corpo, conversa_id=conversa_id, lead_id=lead_id)
    return {"mapa_ocorrencias": mapa_ocorrencias}


async def _confirmar_cargos_selecao_evento(
    *,
    fluxo: dict,
    vaga_id_ref: str,
    cargos_escolhidos: list[str],
    coleta_curriculo: bool,
    conversa_id: str,
    instance_name: str,
    token: str,
    phone: str,
    lead_id: str,
    fila_candidaturas_pendentes: list[dict] | None = None,
) -> None:
    """Compartilhado entre `listando_cargos_selecao` (SQS-49, escolha de cargo
    dentro de 1 seleção já aberta) e `listou_ocorrencias_cargo`/fila
    (S-EMP-AUD-023 passos 2 e 3, o cargo já vem escolhido desde o Nível 1/2 ou
    de um item dequeueado da fila) — decide a rota certa (SQS-56: com ou sem
    coleta prévia de currículo) depois que o(s) cargo(s) já estão definidos.
    Extraída sem mudar comportamento do call site original
    (`listando_cargos_selecao`, que nunca passa `fila_candidaturas_pendentes`).
    `fila_candidaturas_pendentes`, quando não None, é persistida no fluxo pra
    ser consumida ao final desta rota (seção 5, regra 5, passo 3)."""
    display_str = ", ".join(cargos_escolhidos)
    campos_fila = (
        {"fila_candidaturas_pendentes": fila_candidaturas_pendentes}
        if fila_candidaturas_pendentes is not None else {}
    )

    if coleta_curriculo is False:
        def _buscar_detalhes_convocacao():
            v_res = supabase.table("vagas").select(
                "observacoes_selecao, datas_selecao, local_entrevista, empresa_id"
            ).eq("id", vaga_id_ref).maybe_single().execute()
            v = v_res.data or {}
            empresa_nome_conv = ""
            empresa_id_v = v.get("empresa_id")
            if empresa_id_v:
                emp_res = supabase.table("empresas").select(
                    "nome, nome_fantasia"
                ).eq("id", empresa_id_v).maybe_single().execute()
                emp = emp_res.data or {}
                empresa_nome_conv = emp.get("nome_fantasia") or emp.get("nome") or ""
            return v, empresa_nome_conv

        detalhes_vaga, empresa_nome_conv = await _supabase_to_thread(_buscar_detalhes_convocacao)

        datas = detalhes_vaga.get("datas_selecao") or []
        data_hora_txt = ""
        if datas:
            d0 = datas[0]
            data_iso = d0.get("data", "")
            partes_data = data_iso.split("-")
            data_fmt = f"{partes_data[2]}/{partes_data[1]}/{partes_data[0]}" if len(partes_data) == 3 else data_iso
            hora_fmt = d0.get("hora", "")
            data_hora_txt = f"{data_fmt}" + (f" às {hora_fmt}" if hora_fmt else "")
        local_txt = detalhes_vaga.get("local_entrevista") or ""
        obs_txt = detalhes_vaga.get("observacoes_selecao") or ""

        linhas_convocacao = [
            f"🎉 Você está convocado(a) para o processo seletivo"
            + (f" *{empresa_nome_conv}*!" if empresa_nome_conv else "!") + "\n",
            f"📋 Cargo(s): *{display_str}*",
        ]
        if data_hora_txt:
            linhas_convocacao.append(f"📅 Data: *{data_hora_txt}*")
        if local_txt:
            linhas_convocacao.append(f"📍 Local: *{local_txt}*")
        if obs_txt:
            linhas_convocacao.append(f"ℹ️ Observações: {obs_txt}")
        linhas_convocacao.append("\nPara confirmar sua presença, digite seu *nome completo*:")
        await _enviar(
            instance_name, token, phone, "\n".join(linhas_convocacao),
            conversa_id=conversa_id, lead_id=lead_id,
        )

        await _set_fluxo_async(conversa_id, {
            **_fluxo_sem_falhas_atendente(fluxo),
            "etapa": "confirmando_presenca_nome",
            "cargos_escolhidos": cargos_escolhidos,
            "vaga_id_selecionada": vaga_id_ref,
            "empresa_nome_selecao": empresa_nome_conv,
            "tentativas_confirmacao_presenca": 0,
            **campos_fila,
        })
        return

    await _enviar(
        instance_name, token, phone,
        f"Ótimo! Você escolheu: *{display_str}* ✅\n\nPara finalizar, preciso do seu *nome completo*:",
        conversa_id=conversa_id, lead_id=lead_id,
    )
    await _set_fluxo_async(conversa_id, {
        **_fluxo_sem_falhas_atendente(fluxo),
        "etapa": "coletando_nome_candidato",
        "cargos_escolhidos": cargos_escolhidos,  # lista — AC10 SQS-49
        "vaga_id_selecionada": vaga_id_ref,
        "banco_talentos": False,
        **campos_fila,
    })


def _montar_card_vaga(vaga: dict) -> str:
    """S-EMP-CARD-01: monta a mensagem-card da vaga com copy atraente, incluindo
    APENAS os campos preenchidos (benefícios/salário/carga/requisitos faltam em
    ~40-54% das vagas — nunca renderizar rótulo vazio)."""
    linhas: list[str] = []
    titulo = (vaga.get("titulo") or "").strip()
    if titulo:
        linhas.append(f"🌟 *{titulo}*")
    descricao = (vaga.get("descricao") or "").strip()
    if descricao:
        linhas.append(f"\n📝 {descricao}")
    resumo: list[str] = []
    salario = (vaga.get("salario") or "").strip()
    if salario:
        resumo.append(f"💰 {salario}")
    carga = (vaga.get("carga_horaria") or "").strip()
    if carga:
        resumo.append(f"🕐 {carga}")
    contrato = (vaga.get("tipo_contrato") or "").strip()
    if contrato:
        resumo.append(f"📋 {contrato}")
    if resumo:
        linhas.append("\n" + " · ".join(resumo))
    requisitos = (vaga.get("requisitos") or "").strip()
    if requisitos:
        linhas.append(f"\n✅ *Requisitos:*\n{requisitos}")
    beneficios = (vaga.get("beneficios") or "").strip()
    if beneficios:
        linhas.append(f"\n🎁 *Benefícios:*\n{beneficios}")
    if not linhas:
        # L1 (QA): vaga sem nenhum campo preenchido — nunca enviar mensagem em
        # branco. Em produção não ocorre (descrição é sempre preenchida), mas o
        # fallback deixa o fluxo robusto.
        return "📋 *Vaga disponível*\n\nConfira os detalhes com a equipe e responda se deseja se candidatar."
    return "\n".join(linhas)


async def _apresentar_card_e_confirmar_interesse(
    *,
    vaga_id: str,
    cargo_escolhido: str,
    fluxo: dict,
    fila_restante: list[dict],
    usar_prefill: bool,
    conversa_id: str,
    instance_name: str,
    token: str,
    phone: str,
    lead_id: str,
) -> None:
    """S-EMP-CARD-01: antes de coletar qualquer dado (só vaga_normal), mostra o
    card da vaga (msg 1) + a pergunta sim/não (msg 2) e para em
    `confirmando_interesse_vaga`. O SIM re-entra em `_rotear_ocorrencia_escolhida`
    com `interesse_confirmado=True` (pula este portão)."""
    def _buscar_vaga():
        res = supabase.table("vagas").select(
            "titulo, descricao, beneficios, requisitos, salario, carga_horaria, tipo_contrato"
        ).eq("id", vaga_id).maybe_single().execute()
        data = res.data
        if isinstance(data, list):  # defensivo: maybe_single deve dar dict, mas mocks devolvem lista
            data = data[0] if data else {}
        return data or {}

    vaga = await _supabase_to_thread(_buscar_vaga)
    await _enviar(
        instance_name, token, phone, _montar_card_vaga(vaga),
        conversa_id=conversa_id, lead_id=lead_id,
    )
    await _enviar(
        instance_name, token, phone,
        "Curtiu a vaga? 💜 Para enviar seu currículo e concorrer, responda *SIM*.\n"
        "Se não for esta, responda *NÃO* que eu te mostro outras. 👀",
        conversa_id=conversa_id, lead_id=lead_id,
    )
    await _set_fluxo_async(conversa_id, {
        **_fluxo_sem_falhas_atendente(fluxo),
        "perfil": "publico",
        "etapa": "confirmando_interesse_vaga",
        "vaga_id_selecionada": vaga_id,
        "cargo_selecionado": cargo_escolhido,
        "banco_talentos": False,
        "fila_candidaturas_pendentes": fila_restante,
        "usar_prefill_interesse": usar_prefill,
        "nome_candidato_prefill": fluxo.get("nome_candidato_prefill", "") if usar_prefill else "",
        "historico_vagas_aplicadas": fluxo.get("historico_vagas_aplicadas") or [],
    })


async def _rotear_ocorrencia_escolhida(
    *,
    ocorrencia: dict,
    fila_restante: list[dict],
    fluxo: dict,
    conversa_id: str,
    instance_name: str,
    token: str,
    phone: str,
    lead_id: str,
    usar_prefill: bool = False,
) -> None:
    """S-EMP-AUD-023 passo 3 (seção 5, regra 5) — roteia 1 ocorrência (a
    primeira escolhida no Nível 2, OU um item dequeueado de
    `fila_candidaturas_pendentes`) pra sua rota completa por tipo (seleção vs.
    vaga individual), persistindo `fila_restante` no fluxo resultante pra ser
    consumida automaticamente ao final dessa rota.

    `usar_prefill`: só True pra 1ª ocorrência escolhida no Nível 2 (mantém o
    atalho de UX já existente — nome já digitado nesta sessão). Itens
    dequeueados da fila SEMPRE usam False — regra 5 é explícita: "nunca
    reaproveitando nome/dados entre elas", porque são rotas de candidatura
    diferentes por tipo (seleção pede nome+telefone própria; vaga individual
    segue outro link) e reaproveitar dado de uma pra outra mistura contexto."""
    vaga_id_escolhida = ocorrencia["vaga_id"]
    cargo_escolhido = ocorrencia["cargo_titulo_original"]

    if ocorrencia["tipo"] == "selecao_evento":
        def _buscar_coleta_curriculo():
            res = supabase.table("vagas").select("coleta_curriculo").eq(
                "id", vaga_id_escolhida
            ).maybe_single().execute()
            return (res.data or {}).get("coleta_curriculo", True)

        coleta_curriculo_v = await _supabase_to_thread(_buscar_coleta_curriculo)
        await _confirmar_cargos_selecao_evento(
            fluxo=fluxo,
            vaga_id_ref=vaga_id_escolhida,
            cargos_escolhidos=[cargo_escolhido],
            coleta_curriculo=coleta_curriculo_v,
            conversa_id=conversa_id,
            instance_name=instance_name, token=token, phone=phone, lead_id=lead_id,
            fila_candidaturas_pendentes=fila_restante,
        )
        return

    # S-EMP-CARD-01: portão do card + confirmação de interesse (só vaga_normal).
    # Na 1ª passada mostra o card e para em `confirmando_interesse_vaga`; o SIM
    # re-entra aqui com `interesse_confirmado=True` e segue a rota normal abaixo.
    if not fluxo.get("interesse_confirmado"):
        await _apresentar_card_e_confirmar_interesse(
            vaga_id=vaga_id_escolhida, cargo_escolhido=cargo_escolhido,
            fluxo=fluxo, fila_restante=fila_restante, usar_prefill=usar_prefill,
            conversa_id=conversa_id, instance_name=instance_name, token=token,
            phone=phone, lead_id=lead_id,
        )
        return

    # vaga_normal — mesma rota de sempre (SQS-41 Ação 2.3: pergunta unidade
    # quando a vaga é global; senão coleta nome direto).
    def _buscar_unidade_destino_e_unidades():
        v_res = supabase.table("vagas").select("id, unidade_destino").eq(
            "id", vaga_id_escolhida
        ).maybe_single().execute()
        unidade_destino_v = (v_res.data or {}).get("unidade_destino", "")
        unidades_disp = []
        if unidade_destino_v == "global":
            u_res = supabase.table("unidades_cuca").select("id, nome").eq(
                "ativo", True
            ).order("nome").execute()
            unidades_disp = u_res.data or []
        return unidade_destino_v, unidades_disp

    unidade_destino_v, unidades_disponiveis = await _supabase_to_thread(
        _buscar_unidade_destino_e_unidades
    )

    if unidade_destino_v == "global":
        linhas_unid = [
            "🌐 *Esta vaga é para toda a Rede CUCA!*\n\n"
            "Qual unidade fica mais próxima da sua residência?\n"
        ]
        for idx_u, u in enumerate(unidades_disponiveis, start=1):
            linhas_unid.append(f"*{idx_u}.* {u['nome']}")
        linhas_unid.append("\nDigite *menu* para ver outras opções.")
        if await _enviar(
            instance_name, token, phone, "\n".join(linhas_unid),
            conversa_id=conversa_id, lead_id=lead_id,
        ):
            await _set_fluxo_async(conversa_id, {
                **_fluxo_sem_falhas_atendente(fluxo),
                "etapa": "aguardando_escolha_unidade",
                "vaga_id_selecionada": vaga_id_escolhida,
                "banco_talentos": False,
                "historico_vagas_aplicadas": fluxo.get("historico_vagas_aplicadas") or [],
                "unidades_opcoes": unidades_disponiveis,
                "fila_candidaturas_pendentes": fila_restante,
                # Regra 5: item dequeueado da fila (usar_prefill=False) nunca
                # reaproveita nome de uma candidatura anterior — limpa o
                # prefill aqui, porque o handler de aguardando_escolha_unidade
                # (que decide se pula a coleta de nome) não sabe de onde essa
                # etapa foi alcançada e usaria o prefill antigo por padrão.
                **({} if usar_prefill else {"nome_candidato_prefill": ""}),
            })
        return

    nome_prefill = fluxo.get("nome_candidato_prefill", "") if usar_prefill else ""
    if nome_prefill:
        await _finalizar_candidatura_self(
            instance_name, token, phone, conversa_id,
            {**fluxo, "fila_candidaturas_pendentes": fila_restante},
            nome_prefill, phone, vaga_id_escolhida, False, lead_id=lead_id,
        )
    else:
        if await _enviar(
            instance_name, token, phone,
            "Para finalizar sua candidatura, preciso do seu *nome completo*:",
            conversa_id=conversa_id, lead_id=lead_id,
        ):
            await _set_fluxo_async(conversa_id, {
                "perfil": "publico",
                "etapa": "coletando_nome_candidato",
                "vaga_id_selecionada": vaga_id_escolhida,
                "banco_talentos": False,
                "historico_vagas_aplicadas": fluxo.get("historico_vagas_aplicadas") or [],
                "fila_candidaturas_pendentes": fila_restante,
            })


async def _mostrar_categorias(
    instance_name: str,
    token: str,
    phone: str,
    conversa_id: str,
    lead_id: str,
    mapa_categorias: dict,
) -> None:
    linhas = ["💼 *Vagas abertas na Rede CUCA — Escolha uma categoria:*\n"]
    for k, v in mapa_categorias.items():
        subcats = ", ".join(vg["titulo"].lower() for vg in v["vagas"][:3])
        total = len(v["vagas"])
        linhas.append(
            f"*{k}.* {v['categoria']} ({subcats}) - ({total} vaga{'s' if total > 1 else ''})"
        )
    linhas.append(
        "\nDigite o *número* da categoria para ver as vagas disponíveis.\n"
        "Digite *menu* para ver outras opções.\n"
        "Ou diga *banco de talentos* para deixar seu currículo para futuras oportunidades."
    )
    await _enviar(instance_name, token, phone, "\n".join(linhas), conversa_id=conversa_id, lead_id=lead_id)


async def _mostrar_vagas_da_categoria(
    instance_name: str,
    token: str,
    phone: str,
    conversa_id: str,
    lead_id: str,
    cat_data: dict,
) -> dict:
    cat_vagas = cat_data["vagas"]  # list of {"id", "titulo", "unidade_destino"}
    linhas_cat = [f"💼 *{cat_data['categoria']} — Vagas disponíveis:*\n"]
    mapa_vagas_cat: dict = {}
    ultima_vaga_id_cat = None
    for ic, vc in enumerate(cat_vagas, start=1):
        linhas_cat.append(f"*{ic}.* {vc['titulo']}")
        mapa_vagas_cat[str(ic)] = vc["id"]
        ultima_vaga_id_cat = vc["id"]
    linhas_cat.append(
        "\nDigite o *número* da vaga para se candidatar.\n"
        "Digite *menu* para ver outras opções."
    )
    await _enviar(instance_name, token, phone, "\n".join(linhas_cat), conversa_id=conversa_id, lead_id=lead_id)
    return {
        "mapa_vagas": mapa_vagas_cat,
        "ultima_vaga_id": ultima_vaga_id_cat,
        "_vagas_meta": {vc["id"]: vc for vc in cat_vagas},
        "categoria_escolhida": cat_data,
    }


async def _voltar_etapa_publico(
    *,
    fluxo: dict,
    etapa: str,
    conversa_id: str,
    instance_name: str,
    token: str,
    phone: str,
    lead_id: str,
) -> bool:
    etapa_anterior = _ETAPA_ANTERIOR.get(etapa)
    if not etapa_anterior:
        return False

    if etapa_anterior == "inicio":
        await _mostrar_menu_opcoes(instance_name, token, phone, conversa_id, lead_id)
        # S-ATD-03 (AC7): depois do menu a conversa espera a opção (`menu_inicial`, sem `perfil`).
        # Antes gravava `perfil: publico` + `etapa: inicio`, e o "3" respondido ia para a etapa
        # `inicio` de `_processar_publico` em vez de ser a opção 3 do menu.
        await _set_fluxo_async(conversa_id, _fluxo_menu_inicial(fluxo))
        return True

    if etapa_anterior == "listou_categorias":
        mapa_categorias = fluxo.get("mapa_categorias") or {}
        if not mapa_categorias:
            return False
        await _mostrar_categorias(instance_name, token, phone, conversa_id, lead_id, mapa_categorias)
        novo_fluxo = _limpar_campos_navegacao_publico(fluxo, manter_categoria=False)
        await _set_fluxo_async(conversa_id, {
            **novo_fluxo,
            "perfil": "publico",
            "etapa": "listou_categorias",
            "mapa_categorias": mapa_categorias,
        })
        return True

    if etapa_anterior == "listou_vagas":
        cat_data = fluxo.get("categoria_escolhida")
        if not cat_data:
            mapa_categorias = fluxo.get("mapa_categorias") or {}
            if mapa_categorias:
                await _mostrar_categorias(instance_name, token, phone, conversa_id, lead_id, mapa_categorias)
                await _set_fluxo_async(conversa_id, {
                    **_limpar_campos_navegacao_publico(fluxo, manter_categoria=False),
                    "perfil": "publico",
                    "etapa": "listou_categorias",
                    "mapa_categorias": mapa_categorias,
                })
                return True
            return False
        meta_vagas = await _mostrar_vagas_da_categoria(
            instance_name, token, phone, conversa_id, lead_id, cat_data,
        )
        novo_fluxo = _limpar_campos_navegacao_publico(fluxo, manter_categoria=True)
        await _set_fluxo_async(conversa_id, {
            **novo_fluxo,
            "perfil": "publico",
            "etapa": "listou_vagas",
            **meta_vagas,
        })
        return True

    # S-EMP-AUD-023 passo 2 (seção 5, regra 6): voltar de listou_ocorrencias_cargo
    if etapa_anterior == "listou_cargos_consolidados":
        mapa_cargos = fluxo.get("mapa_cargos_consolidados") or {}
        if not mapa_cargos:
            return False
        await _mostrar_cargos_consolidados(instance_name, token, phone, conversa_id, lead_id, mapa_cargos)
        novo_fluxo = _limpar_campos_navegacao_publico(fluxo, manter_categoria=False)
        novo_fluxo.pop("mapa_ocorrencias", None)
        await _set_fluxo_async(conversa_id, {
            **novo_fluxo,
            "perfil": "publico",
            "etapa": "listou_cargos_consolidados",
            "mapa_cargos_consolidados": mapa_cargos,
        })
        return True

    return False


_MENSAGENS_CONFIRMACAO_TROCA_ROTA = {
    "empresa": "Percebi que você quer divulgar uma vaga ou marcar um processo seletivo, como empresa.",
    "candidato_vaga": "Percebi que você quer se candidatar a uma vaga.",
    "banco_talentos": "Percebi que você quer deixar seu currículo no banco de talentos.",
    "upload": "Percebi que você quer enviar seu currículo.",
}


async def _perguntar_confirmacao_troca_rota(
    sem: dict,
    conversa_id: str,
    phone: str,
    instance_name: str,
    token: str,
    lead_id: str,
    unidade_cuca: str = "",
) -> None:
    """Pergunta antes de trocar de rota no meio da conversa (S-WM-20 Task 5,
    ajuste 3), em vez de reroteirar em silêncio. Guarda a classificação
    pendente no fluxo; a confirmação real acontece em
    `confirmando_troca_rota` (`processar_mensagem_empregabilidade`)."""
    contexto = _MENSAGENS_CONFIRMACAO_TROCA_ROTA.get(
        sem.get("intencao", "ambiguo"), "Percebi que você quer falar sobre outro assunto.",
    )
    await _enviar(
        instance_name, token, phone,
        f"{contexto} É isso mesmo? Responda *sim* ou *não*.",
        conversa_id=conversa_id, lead_id=lead_id,
    )
    await _set_fluxo_async(conversa_id, {
        "etapa": "confirmando_troca_rota",
        "_troca_rota_pendente": sem,
        "_troca_rota_unidade_cuca": unidade_cuca,
    })


async def _quer_sair_semantico(
    texto: str,
    perfil: str,
    etapa: str,
    conversa_id: str,
    phone: str,
    instance_name: str,
    token: str,
    mensagem_customizada: str | None = None,
) -> bool:
    """Variante de alta precisão para etapas de DADO livre (nome de candidato):
    honra só `quer_sair`, nunca `mudou_de_assunto` — um nome
    incomum ou fora do padrão teria falso-positivo alto demais nesse sinal
    (qualquer texto é potencialmente um nome válido, diferente de CNPJ/e-mail/
    telefone, que têm formato verificável). Retorna True se encerrou o fluxo
    (chamador deve dar `return` em seguida).

    S-EMP-AUD-029: `mensagem_customizada` é repassado direto pra
    `_encerrar_fluxo` (opcional, não muda nenhum call site existente)."""
    from intencao_detector import avaliar_mensagem_contextual  # noqa: PLC0415
    sem = await avaliar_mensagem_contextual(
        texto, perfil=perfil, etapa=etapa, ultima_msg_bot=await _ultima_mensagem_bot_async(conversa_id),
    )
    # S-EMP-AUD-043: mesma guarda de `_escape_semantico_ou_none` — pergunta sobre o assunto não
    # é despedida. Aqui a etapa chamadora trata o texto como dado livre quando retorna False
    # (ex.: nome de candidato); uma pergunta rara nessa etapa vira dado igual a hoje, sem piorar.
    if sem["quer_sair"] and not _pergunta_generica_nao_e_saida(texto):
        await _encerrar_fluxo(conversa_id, instance_name, token, phone, perfil, mensagem_customizada)
        return True
    return False


# S-EMP-AUD-024: nas etapas de coleta de nome (DADO livre), qualquer texto é
# tratado como nome válido — não dá pra usar o sub-sinal `mudou_de_assunto`
# do classificador ali (falso-positivo alto em nome incomum, mesmo motivo de
# `_quer_sair_semantico` acima). Mas frases de troca de rota muito comuns
# ("quero ver vagas", "sou empresa"...) não são nomes de jeito nenhum — esse
# fast-path de padrões literais de alta precisão resolve isso SEM tocar no
# classificador semântico (zero risco de regredir a mitigação já existente
# pra nome incomum, que continua intocada: só cai aqui se o texto bater
# exatamente com um destes padrões).
_FRASES_ROTA_ALTA_PRECISAO_EMPRESA = (
    "sou empresa", "sou uma empresa", "eu sou empresa", "represento uma empresa",
    "represento a empresa", "quero divulgar vaga", "quero divulgar uma vaga",
    "quero cadastrar vaga", "quero cadastrar uma vaga", "sou empregador",
)
_FRASES_ROTA_ALTA_PRECISAO_VAGAS = (
    "ver vagas", "quero ver vagas", "quero ver outras vagas", "outras vagas",
    "ver outras vagas", "outra vaga", "outras vaga", "quero ver outra vaga",
    "vagas abertas", "quero ver as vagas", "ver as vagas",
)
_FRASES_ROTA_ALTA_PRECISAO_AMBIGUA = ("voltar", "quero voltar", "menu", "menu inicial")


def _deteccao_literal_troca_rota(texto: str) -> dict | None:
    """Reconhece, por comparação literal (sem LLM), frases de troca de rota
    de alta precisão que não podem ser confundidas com um nome. Retorna um
    dict no mesmo formato de `avaliar_mensagem_contextual` (pronto pra
    `_perguntar_confirmacao_troca_rota`) ou None se não bateu com nenhum
    padrão — nesse caso o chamador segue tratando o texto como nome,
    normalmente."""
    t = texto.strip().lower()
    if t in _FRASES_ROTA_ALTA_PRECISAO_EMPRESA:
        return {"intencao": "empresa", "quer_sair": False, "mudou_de_assunto": True}
    if t in _FRASES_ROTA_ALTA_PRECISAO_VAGAS:
        return {"intencao": "candidato_vaga", "quer_sair": False, "mudou_de_assunto": True}
    if t in _FRASES_ROTA_ALTA_PRECISAO_AMBIGUA:
        return {"intencao": "ambiguo", "quer_sair": False, "mudou_de_assunto": True}
    return None


# S-EMP-AUD-028: o fast-path literal acima só cobre frases que batem
# exatamente com uma lista fixa — não generaliza pra formas novas de dizer a
# mesma coisa ("Eu quero ver vagas", "Quero ver vagas abertas"...), reproduzido
# ao vivo pelo Junior (conversa 108da528, 19/08). Decisão do Junior: em vez de
# crescer a lista fixa (público do canal se comunica de formas variadas
# demais pra mensurar num dicionário), uma camada de IA dedicada assume só
# quando o fast-path não resolve — condicional, isolada do classificador
# semântico genérico (`avaliar_mensagem_contextual`, 17+ call sites), pra não
# arriscar regredir nada lá.
_CLASSIFICACOES_TROCA_ROTA_VALIDAS = {"troca_rota_empresa", "troca_rota_vagas", "nome_valido"}


async def _chamar_ia_classificar_troca_rota(texto: str) -> dict:
    """Chamada real ao GPT-4o-mini, isolada em função própria pra permitir
    mock direto nos testes (mesmo padrão de `_chamar_gpt_contextual` em
    `intencao_detector.py` e `_chamar_ia_normalizacao_cargos` acima)."""
    from openai import AsyncOpenAI  # noqa: PLC0415
    client = AsyncOpenAI(api_key=os.getenv("OPENAI_API_KEY"))
    response = await client.chat.completions.create(
        model="gpt-4o-mini",
        messages=[{
            "role": "user",
            "content": (
                "Você interpreta mensagens de WhatsApp de um canal de Empregabilidade "
                "da rede CUCA, numa etapa em que o bot está pedindo o NOME COMPLETO da "
                "pessoa (candidato ou confirmação de presença).\n\n"
                "A pessoa respondeu algo que NÃO é o nome dela — está pedindo pra trocar "
                "de assunto. Classifique em UMA categoria:\n"
                "- 'troca_rota_empresa': a pessoa está dizendo que é empresa/empregador e "
                "quer divulgar ou cadastrar vaga (não é candidato)\n"
                "- 'troca_rota_vagas': a pessoa está pedindo pra ver vagas/oportunidades "
                "de emprego disponíveis, em vez de continuar dando o nome\n"
                "- 'nome_valido': a pessoa deu um nome (comum ou incomum, com ou sem "
                "sobrenome, mesmo que pareça estranho ou seja um nome que você não "
                "reconhece) — na dúvida entre um nome incomum e uma troca de assunto, "
                "prefira SEMPRE 'nome_valido'. Só classifique como troca de rota se a "
                "frase for claramente um PEDIDO relacionado a vaga/empresa, não um nome "
                "de pessoa.\n\n"
                "Retorne SOMENTE JSON com a chave 'classificacao', um dos 3 valores acima.\n\n"
                f"Mensagem: {texto}"
            ),
        }],
        response_format={"type": "json_object"},
        temperature=0.0,
        max_tokens=30,
    )
    registrar_uso(response, feature="empregabilidade_rota")  # PLANO-023: consumo em ai_usage_logs
    return json.loads(response.choices[0].message.content)


async def _classificar_troca_rota_ia(texto: str) -> str:
    """Orquestra a chamada de IA + fail-safe. Nunca propaga exceção: qualquer
    falha (rede, JSON malformado, resposta fora do esperado) cai em
    'nome_valido' — nunca trava alguém de dar o nome só porque a IA falhou
    (mesmo padrão de fail-safe já usado na S-EMP-AUD-023 passo 4)."""
    try:
        resultado = await _chamar_ia_classificar_troca_rota(texto)
        classificacao = resultado.get("classificacao")
        if classificacao not in _CLASSIFICACOES_TROCA_ROTA_VALIDAS:
            return "nome_valido"
        return classificacao
    except Exception as exc:
        logger.warning("[_classificar_troca_rota_ia] erro, fallback seguro: %s", exc)
        return "nome_valido"


async def _escape_literal_ou_none(
    texto: str,
    conversa_id: str,
    phone: str,
    instance_name: str,
    token: str,
    lead_id: str,
    unidade_cuca: str = "",
) -> bool:
    """Wrapper de conveniência: aplica `_deteccao_literal_troca_rota` e, se
    bateu, já dispara a pergunta de confirmação de troca de rota (mesmo
    mecanismo usado pelo classificador semântico). Se o fast-path literal não
    bater, cai pro fallback de IA dedicada (S-EMP-AUD-028) — só chamado nesse
    caso, custo/latência zero quando o fast-path já resolve. Retorna True se
    tratou a mensagem — o chamador deve dar `return` em seguida."""
    sem_literal = _deteccao_literal_troca_rota(texto)
    if sem_literal is not None:
        await _perguntar_confirmacao_troca_rota(
            sem_literal, conversa_id, phone, instance_name, token, lead_id, unidade_cuca,
        )
        return True

    classificacao_ia = await _classificar_troca_rota_ia(texto)
    if classificacao_ia == "nome_valido":
        return False
    sem_ia = {
        "intencao": "empresa" if classificacao_ia == "troca_rota_empresa" else "candidato_vaga",
        "quer_sair": False,
        "mudou_de_assunto": True,
    }
    await _perguntar_confirmacao_troca_rota(
        sem_ia, conversa_id, phone, instance_name, token, lead_id, unidade_cuca,
    )
    return True


# ---------------------------------------------------------------------------
# Fluxo de EMPRESA
# ---------------------------------------------------------------------------

async def _processar_empresa(
    texto: str,
    phone: str,
    instance_name: str,
    token: str,
    lead_id: str,
    conversa_id: str,
    unidade_cuca: str,
):
    fluxo = await _get_fluxo_async(conversa_id)
    etapa = fluxo.get("etapa", "solicitar_cnpj")

    async def e(msg: str):
        await _enviar(instance_name, token, phone, msg, conversa_id=conversa_id, lead_id=lead_id)

    # Encerramento em qualquer etapa pós-ação
    if _quer_encerrar(texto) and etapa not in ("aguardando_cnpj", "confirmando_cadastro", "confirmando_cadastro_com_correcao"):
        await _encerrar_fluxo(conversa_id, instance_name, token, phone, "empresa")
        return

    # --- RETOMADA: empresa já identificada voltando sem etapa ativa ---
    if etapa in ("", None) or etapa == "encerrado":
        empresa_id = fluxo.get("empresa_id")
        empresa_nome = fluxo.get("empresa_nome_exibicao") or fluxo.get("empresa_nome", "")
        if empresa_id and empresa_nome:
            await e(
                f"Olá! 👋 Que bom ter você de volta.\n\n"
                f"Vi que você já tem cadastro conosco como *{empresa_nome}*.\n\n"
                f"O que deseja fazer?\n\n{_MENU_ACOES_EMPRESA}"
            )
            fluxo["etapa"] = "menu_empresa_acoes"
            await _set_fluxo_async(conversa_id, fluxo)
            return

    # --- ETAPA: menu_empresa_retomada (legado — redireciona para menu_empresa_acoes) ---
    if etapa == "menu_empresa_retomada":
        empresa_id = fluxo.get("empresa_id")
        empresa_nome = fluxo.get("empresa_nome_exibicao") or fluxo.get("empresa_nome", "")
        await e(
            f"Olá! 👋 Que bom ter você de volta, *{empresa_nome}*.\n\n"
            f"O que deseja fazer?\n\n{_MENU_ACOES_EMPRESA}"
        )
        fluxo["etapa"] = "menu_empresa_acoes"
        await _set_fluxo_async(conversa_id, fluxo)
        return

    # --- ETAPA: menu_empresa_acoes ---
    if etapa == "menu_empresa_acoes":
        t = texto.strip().lower()
        empresa_id = fluxo.get("empresa_id")
        empresa_nome = fluxo.get("empresa_nome_exibicao") or fluxo.get("empresa_nome", "")
        if t in ("1", "nova vaga", "divulgar", "criar", "cadastrar"):
            # SQS-41: unidade escolhida no formulário web — vai direto coletar e-mail do responsável
            await e(
                "Ótimo! 🎯 Antes de gerar o link da vaga, preciso de algumas informações do *responsável pelo processo seletivo*.\n\n"
                "Qual é o *e-mail* para receber os currículos?\n"
                "(pode ser diferente do e-mail geral da empresa)"
            )
            await _set_fluxo_async(conversa_id, {
                "perfil": "empresa",
                "etapa": "coletando_email_responsavel",
                "empresa_id": empresa_id,
                "empresa_nome": fluxo.get("empresa_nome", ""),
                "empresa_nome_exibicao": empresa_nome,
                "cnpj": fluxo.get("cnpj"),
            })
        elif t in ("2", "consultar", "status", "acompanhar", "vagas"):
            await _set_fluxo_async(conversa_id, {**fluxo, "etapa": "consulta_empresa"})
            await _processar_consulta_empresa("todas", phone, instance_name, token, fluxo, conversa_id)
        elif t in ("3", "editar", "alterar", "modificar"):
            # S-ATD-04 (AC7): a etapa de seleção só é gravada dentro da listagem, quando há vaga.
            await _listar_vagas_para_acao(empresa_id, instance_name, token, phone, "edicao", conversa_id, fluxo)
        elif t in ("4", "cancelar", "encerrar vaga", "remover vaga"):
            await _listar_vagas_para_acao(empresa_id, instance_name, token, phone, "cancelamento", conversa_id, fluxo)
        else:
            # S-WM-20 Task 5: parser (match exato) falhou — antes ia direto para
            # _encerrar_fluxo em qualquer texto não reconhecido (o mais agressivo
            # dos casos, encerrava a conversa numa simples ambiguidade). Agora
            # tenta o classificador semântico antes; só encerra/reroteia se ele
            # tiver sinal claro, senão apenas re-apresenta o menu.
            tratado = await _escape_semantico_ou_none(
                texto, "empresa", etapa, conversa_id, phone, instance_name, token, lead_id,
                unidade_cuca,
            )
            if not tratado:
                await e(
                    f"Não entendi. Escolha uma das opções:\n\n{_MENU_ACOES_EMPRESA}"
                )
        return

    # --- ETAPA: perguntando_unidade_vaga (DEPRECADO — SQS-41 moveu seleção para o formulário web) ---
    # Redireciona conversas já neste estado para o novo fluxo de coleta de e-mail
    if etapa == "perguntando_unidade_vaga":
        empresa_id = fluxo.get("empresa_id")
        empresa_nome = fluxo.get("empresa_nome_exibicao") or fluxo.get("empresa_nome", "")
        await e(
            "Ótimo! 🎯 Antes de gerar o link da vaga, preciso de algumas informações do *responsável pelo processo seletivo*.\n\n"
            "Qual é o *e-mail* para receber os currículos?\n"
            "(pode ser diferente do e-mail geral da empresa)"
        )
        await _set_fluxo_async(conversa_id, {
            "perfil": "empresa",
            "etapa": "coletando_email_responsavel",
            "empresa_id": empresa_id,
            "empresa_nome": fluxo.get("empresa_nome", ""),
            "empresa_nome_exibicao": empresa_nome,
            "cnpj": fluxo.get("cnpj"),
        })
        return

    # --- ETAPA: selecionando_vaga_edicao ---
    if etapa == "selecionando_vaga_edicao":
        empresa_id = fluxo.get("empresa_id")
        # S-ATD-04: escolha pela posição ou pelo número da vaga, com a mesma regra da lista. A vaga
        # preenchida não aparece nem é aceita (AC1, AC11); erros seguidos levam à oferta de saída.
        vaga_match = await _escolher_vaga_para_acao(
            acao="edicao", texto=texto, fluxo=fluxo, etapa=etapa, conversa_id=conversa_id,
            phone=phone, instance_name=instance_name, token=token, lead_id=lead_id,
            unidade_cuca=unidade_cuca,
        )
        if vaga_match is None:
            return
        link_edicao = _assinar_link_portal(
            "/empregabilidade/vagas/editar",
            {"vaga_id": vaga_match["id"], "empresa_id": empresa_id},
            ttl_horas=_TTL_LINK_FORMULARIO_HORAS,
        )
        await e(
            f"🔗 Acesse o link abaixo para editar a vaga *{vaga_match['titulo']}*:\n\n"
            f"{link_edicao}\n\n"
            "Todos os dados já estarão preenchidos. Altere apenas o que deseja mudar e clique em *Salvar Alterações*.\n\n"
            "Após o envio, você receberá uma confirmação aqui. As alterações serão validadas pela equipe CUCA antes de a vaga voltar a aceitar candidaturas."
        )
        await _set_fluxo_async(conversa_id, {
            **_fluxo_sem_selecao_vaga(fluxo),
            "etapa": "aguardando_retorno_edicao",
            "link_formulario_exp": _exp_link_formulario(),
            "vaga_edicao_id": vaga_match["id"],
            "vaga_edicao_titulo": vaga_match["titulo"],
        })
        return

    # --- ETAPA: aguardando_retorno_edicao ---
    if etapa == "aguardando_retorno_edicao":
        fluxo_atual = await _get_fluxo_async(conversa_id)
        vaga_editada_id = fluxo_atual.get("vaga_editada_id")
        empresa_id = fluxo_atual.get("empresa_id")
        empresa_nome = fluxo_atual.get("empresa_nome_exibicao") or fluxo_atual.get("empresa_nome", "")
        vaga_titulo = fluxo_atual.get("vaga_editada_titulo") or fluxo_atual.get("vaga_edicao_titulo", "")

        if vaga_editada_id:
            # Portal já confirmou a edição — mensagem enviada pelo loop proativo
            # Se chegar aqui por mensagem manual, mostrar menu
            await e(
                "O que deseja fazer agora?\n\n"
                f"{_MENU_ACOES_EMPRESA}"
            )
            await _set_fluxo_async(conversa_id, {
                "perfil": "empresa",
                "etapa": "menu_empresa_acoes",
                "empresa_id": empresa_id,
                "empresa_nome": fluxo_atual.get("empresa_nome", ""),
                "empresa_nome_exibicao": empresa_nome,
                "cnpj": fluxo_atual.get("cnpj"),
            })
        else:
            empresa_id_ref = fluxo.get("empresa_id")
            vaga_id_ref = fluxo.get("vaga_edicao_id")
            link_edicao = _assinar_link_portal(
                "/empregabilidade/vagas/editar",
                {"vaga_id": vaga_id_ref, "empresa_id": empresa_id_ref},
            )
            await e(
                "Ainda aguardando o preenchimento do formulário de edição. 🕐\n\n"
                f"Caso precise do link novamente:\n🔗 {link_edicao}\n\n"
                "Se precisar de ajuda, entre em contato com a equipe da unidade. 🤝"
            )
        return

    # --- ETAPA: selecionando_vaga_cancelamento ---
    if etapa == "selecionando_vaga_cancelamento":
        # S-ATD-04: mesma escolha da edição, com a regra do cancelamento (só a cancelada fica fora).
        vaga_match = await _escolher_vaga_para_acao(
            acao="cancelamento", texto=texto, fluxo=fluxo, etapa=etapa, conversa_id=conversa_id,
            phone=phone, instance_name=instance_name, token=token, lead_id=lead_id,
            unidade_cuca=unidade_cuca,
        )
        if vaga_match is None:
            return
        data_criacao = vaga_match.get("created_at", "")[:10] if vaga_match.get("created_at") else ""
        await e(
            f"⚠️ Você está prestes a *cancelar* a vaga:\n\n"
            f"📋 *{vaga_match['titulo']}*\n"
            f"📅 Criada em: {data_criacao}\n\n"
            "Uma vaga cancelada *não pode ser reativada*. Para publicar novamente no futuro, será necessário criar uma nova vaga.\n\n"
            "Confirma o cancelamento? Responda *sim* para confirmar ou *não* para voltar."
        )
        await _set_fluxo_async(conversa_id, {
            **_fluxo_sem_selecao_vaga(fluxo),
            "etapa": "confirmando_cancelamento",
            "vaga_cancelar_id": vaga_match["id"],
            "vaga_cancelar_titulo": vaga_match["titulo"],
        })
        return

    # --- ETAPA: confirmando_cancelamento ---
    if etapa == "confirmando_cancelamento":
        t = texto.strip().lower()
        empresa_id = fluxo.get("empresa_id")
        empresa_nome = fluxo.get("empresa_nome_exibicao") or fluxo.get("empresa_nome", "")
        vaga_id_cancelar = fluxo.get("vaga_cancelar_id")
        vaga_titulo_cancelar = fluxo.get("vaga_cancelar_titulo", "")

        if t in _AFIRMATIVO_CANCELAMENTO:
            from datetime import datetime
            def _cancelar_vaga_e_buscar_lead():
                # Buscar histórico atual
                vaga_res = supabase.table("vagas").select(
                    "historico_alteracoes, created_by, unidade_cuca"
                ).eq("id", vaga_id_cancelar).single().execute()
                historico = (vaga_res.data or {}).get("historico_alteracoes") or []
                created_by = (vaga_res.data or {}).get("created_by")
                unidade_vaga = (vaga_res.data or {}).get("unidade_cuca", unidade_cuca)

                nova_entrada = {
                    "tipo": "cancelamento",
                    "canal": "whatsapp",
                    "ator": {"empresa_id": empresa_id},
                    "timestamp": datetime.utcnow().isoformat(),
                }

                supabase.table("vagas").update({
                    "status": "cancelada",
                    "historico_alteracoes": [*historico, nova_entrada],
                    "updated_at": datetime.utcnow().isoformat(),
                }).eq("id", vaga_id_cancelar).execute()

                lead_phone = None
                if created_by:
                    lead_res = supabase.table("leads").select("telefone").eq("id", created_by).single().execute()
                    lead_phone = (lead_res.data or {}).get("telefone")
                return created_by, lead_phone, unidade_vaga

            created_by, lead_phone, unidade_vaga = await _supabase_to_thread(_cancelar_vaga_e_buscar_lead)

            await e(
                f"✅ A vaga *{vaga_titulo_cancelar}* foi *cancelada*.\n\n"
                "Se quiser publicar essa oportunidade novamente no futuro, basta criar uma nova vaga pelo mesmo processo.\n\n"
                "O que deseja fazer agora?\n\n"
                f"{_MENU_ACOES_EMPRESA}"
            )

            # Notificar lead responsável
            if created_by:
                try:
                    if lead_phone:
                        tel_limpo = re.sub(r"\D", "", lead_phone)
                        tel_fmt = tel_limpo if tel_limpo.startswith("55") else f"55{tel_limpo}"
                        msg_lead = (
                            f"❌ *Vaga Cancelada*\n\n"
                            f"A empresa *{empresa_nome}* solicitou o cancelamento da vaga *{vaga_titulo_cancelar}*.\n\n"
                            "O histórico foi registrado. Nenhuma ação é necessária."
                        )
                        try:
                            from meta_adapter_outbound import _meta_enviar  # noqa: PLC0415
                            from campanhas_engine import _get_phone_by_canal_tipo_sync  # noqa: PLC0415
                            canal_info = _get_phone_by_canal_tipo_sync("Institucional")
                            if canal_info:
                                phone_number_id_inst, meta_token_inst = canal_info
                                await _meta_enviar(phone_number_id_inst, tel_fmt, msg_lead, meta_token_inst)
                        except Exception as e_meta:
                            logger.warning(f"Erro ao notificar lead via Meta: {e_meta}")
                except Exception as e_lead:
                    logger.warning(f"[cancelamento] Erro ao notificar lead: {e_lead}")

            await _set_fluxo_async(conversa_id, {
                "perfil": "empresa",
                "etapa": "menu_empresa_acoes",
                "empresa_id": empresa_id,
                "empresa_nome": fluxo.get("empresa_nome", ""),
                "empresa_nome_exibicao": empresa_nome,
                "cnpj": fluxo.get("cnpj"),
            })
        else:
            await e(
                "Cancelamento abortado. A vaga continua ativa.\n\n"
                f"O que deseja fazer?\n\n{_MENU_ACOES_EMPRESA}"
            )
            await _set_fluxo_async(conversa_id, {**fluxo, "etapa": "menu_empresa_acoes"})
        return

    # --- ETAPA: solicitar_cnpj ---
    if etapa == "solicitar_cnpj":
        await e(
            "Olá! 👋 Sou o assistente de empregabilidade do CUCA.\n\n"
            "Para verificar seu cadastro, por favor informe o *CNPJ* da sua empresa (somente números):"
        )
        await _set_fluxo_async(conversa_id, {"etapa": "aguardando_cnpj"})
        return

    # --- ETAPA: aguardando_cnpj ---
    if etapa == "aguardando_cnpj":
        # Escape: pessoa entrou no fluxo errado e indica que não é empresa
        _frases_nao_empresa = [
            "não sou empresa", "nao sou empresa", "não tenho empresa", "nao tenho empresa",
            "sou pessoa física", "pessoa fisica", "pessoa física",
            "busca de trabalho", "procurando emprego", "procuro emprego",
            "quero trabalhar", "quero emprego", "não tenho cnpj", "nao tenho cnpj",
            "sou candidato", "candidato", "busco emprego", "erro", "voltar", "menu",
        ]
        t_lower = texto.lower()
        if any(f in t_lower for f in _frases_nao_empresa):
            # S-WM-20 Task 5: corrigido o mesmo bug do menu_inicial (regressão
            # crítica já corrigida em _rotear_por_intencao) — aqui também
            # travava a conversa ao setar etapa="menu_inicial" (match exato,
            # sem entender frase livre). Não define fluxo: a próxima mensagem
            # sempre re-entra na detecção semântica, sem travar.
            # S-EMP-AUD-025: essa era uma 2ª cópia solta do texto do menu,
            # fora da função centralizada — o mesmo problema que a S-WM-20 já
            # tinha corrigido uma vez, voltando aqui. Agora chama
            # `_mostrar_menu_opcoes` (fonte única), prevenindo divergência
            # futura de novo.
            await _mostrar_menu_opcoes(
                instance_name, token, phone, conversa_id, lead_id,
                intro="Sem problema! 😊 Vamos recomeçar.\n\nComo posso te ajudar?",
            )
            # S-ATD-03 (AC7): espera a opção do menu. A trava antiga de `menu_inicial` (match
            # exato) não existe mais: `_processar_menu_inicial` cai no classificador quando o
            # número ou a palavra-chave não bate.
            await _set_fluxo_async(conversa_id, _fluxo_menu_inicial(fluxo))
            return

        cnpj_limpo = re.sub(r"\D", "", texto)
        if len(cnpj_limpo) != 14:
            # S-WM-20 Task 5 (achado do Junior em staging): "nao nao, sou uma
            # empresa e gostava de subir uma vaga aqui" não bate em nenhuma
            # frase de _frases_nao_empresa (elas cobrem NEGAÇÃO de ser empresa,
            # não afirmação com mudança de assunto) nem tem 14 dígitos —
            # respondia "CNPJ inválido" para sempre. Parser falhou → tenta o
            # classificador semântico antes de repetir o erro.
            if await _escape_semantico_ou_none(
                texto, "empresa", etapa, conversa_id, phone, instance_name, token, lead_id,
                unidade_cuca,
            ):
                return
            await e("CNPJ inválido. Por favor, informe os *14 dígitos* do CNPJ da sua empresa:\n\n_(Se entrou aqui por engano, digite *menu* para voltar ao início.)_")
            return

        def _buscar_empresa_e_autorizacao():
            emp_res = supabase.table("empresas").select("id, nome, nome_fantasia").eq("cnpj", cnpj_limpo).execute()
            if not emp_res.data:
                return None, set(), False
            empresa_db = emp_res.data[0]
            autorizados_res = supabase.table("empresa_whatsapp_autorizados") \
                .select("telefone").eq("empresa_id", empresa_db["id"]).execute()
            telefones = {row["telefone"] for row in (autorizados_res.data or [])}
            backfill = False
            if not telefones:
                # 1º toque nesse CNPJ (nunca autorizado antes) — vincula este número
                # automaticamente. Janela residual aceita pelo Junior (ver Plano 001,
                # "Why this matters").
                supabase.table("empresa_whatsapp_autorizados").insert({
                    "empresa_id": empresa_db["id"], "telefone": phone, "autorizado_por": None,
                }).execute()
                backfill = True
            return empresa_db, telefones, backfill

        empresa, telefones_autorizados, _backfill_autorizacao = await _supabase_to_thread(_buscar_empresa_e_autorizacao)
        if empresa:
            nome_exibicao = empresa.get("nome_fantasia") or empresa["nome"]

            # SEC-01 v2 (Plano 001): empresa_id não é mais concedido incondicionalmente
            # a quem souber o CNPJ — checa se este número (phone, do webhook) já está
            # na lista de autorizados dessa empresa.
            if telefones_autorizados and phone not in telefones_autorizados:
                # Número diferente dos já autorizados — aciona transbordo humano real
                # em vez de só bloquear (mesmo padrão de SQS-40, ver _processar_empregabilidade).
                logger.warning(
                    f"[SEC-01] Tentativa de acessar empresa {empresa['id']} (CNPJ {cnpj_limpo}) "
                    f"de um WhatsApp não autorizado. phone={phone[:6]}****"
                )
                await _acionar_transbordo_empregabilidade(
                    conversa_id=conversa_id,
                    unidade_cuca=unidade_cuca,
                    instance_name=instance_name,
                    token=token,
                    phone=phone,
                    lead_id=lead_id,
                    motivo="cnpj_numero_nao_autorizado",
                    mensagem_sucesso=(
                        "Esse CNPJ já está cadastrado com outro número de WhatsApp autorizado. 🔒\n\n"
                        "Encaminhamos seu contato para verificação da nossa equipe — em breve alguém "
                        "vai confirmar e liberar o acesso, se for o caso."
                    ),
                    reset_fluxo=True,
                )
                return

            await e(
                f"✅ Empresa *{nome_exibicao}* já está cadastrada!\n\n"
                "Deseja divulgar uma vaga agora? Responda *sim* ou *não*."
            )
            await _set_fluxo_async(conversa_id, {
                "etapa": "aguardando_criar_vaga",
                "cnpj": cnpj_limpo,
                "empresa_id": empresa["id"],
                "empresa_nome": empresa["nome"],
                "empresa_nome_exibicao": nome_exibicao,
            })
            return

        # Empresa não cadastrada — consultar CNPJ Brasil
        await e("🔍 Consultando dados na Receita Federal, aguarde...")
        dados_rf = await _consultar_cnpj(cnpj_limpo)

        if not dados_rf:
            await e(
                "Não encontrei dados para esse CNPJ na Receita Federal. "
                "Verifique se digitou corretamente e tente novamente:"
            )
            return

        situacao = (dados_rf.get("situacao_cadastral") or {}).get("descricao", "").upper()
        if "ATIVA" not in situacao and situacao:
            await e(
                f"⚠️ O CNPJ informado está com situação *{situacao}* na Receita Federal.\n"
                "Não é possível cadastrar empresas inativas. Se houver erro, entre em contato com a unidade."
            )
            await _set_fluxo_async(conversa_id, {})
            return

        msg_dados = _formatar_dados_cnpj(dados_rf)
        await e(
            f"{msg_dados}\n\n"
            "As informações estão corretas? Responda *sim* para confirmar o cadastro.\n"
            "Se algum dado estiver desatualizado, informe o que precisa ser corrigido."
        )

        # Extrair campos para pré-cadastro
        endereco = dados_rf.get("estabelecimento") or {}
        municipio = (endereco.get("municipio") or {}).get("descricao", "")
        uf = endereco.get("uf") or ""
        logradouro = endereco.get("logradouro") or ""
        numero_end = endereco.get("numero") or ""
        end_completo = f"{logradouro}, {numero_end} — {municipio}/{uf}".strip(" ,—/")

        await _set_fluxo_async(conversa_id, {
            "etapa": "confirmando_cadastro",
            "cnpj": cnpj_limpo,
            "dados_rf": {
                "nome": dados_rf.get("razao_social") or "",
                "nome_fantasia": dados_rf.get("nome_fantasia") or "",
                "email": (dados_rf.get("estabelecimento") or {}).get("email") or "",
                "telefone": (dados_rf.get("estabelecimento") or {}).get("telefone1") or "",
                "endereco": end_completo,
                "setor": (dados_rf.get("cnae_fiscal_descricao") or ""),
                "porte": (dados_rf.get("porte") or {}).get("descricao") or "",
            },
        })
        return

    # --- ETAPA: confirmando_cadastro ---
    if etapa == "confirmando_cadastro":
        t = texto.strip().lower()
        dados_rf = fluxo.get("dados_rf", {})
        cnpj = fluxo.get("cnpj", "")

        if t in _AFIRMATIVO_CONFIRMACAO_DETALHADA:
            nome_fantasia = dados_rf.get("nome_fantasia") or None
            def _inserir_empresa_e_autorizacao():
                emp_insert = supabase.table("empresas").insert({
                    "nome": dados_rf.get("nome"),
                    "nome_fantasia": nome_fantasia,
                    "cnpj": cnpj,
                    "email": dados_rf.get("email") or None,
                    "telefone": dados_rf.get("telefone") or None,
                    "endereco": dados_rf.get("endereco") or None,
                    "setor": dados_rf.get("setor") or None,
                    "porte": dados_rf.get("porte") or None,
                    "ativa": True,
                }).execute()
                empresa_id_db = emp_insert.data[0]["id"]
                # SEC-01 v2 (Plano 001): vincula este número como autorizado logo após
                # criar a empresa, antes de qualquer mensagem/estado — nenhuma empresa
                # nova fica com 0 números autorizados (janela que daria auto-bind pro
                # próximo número qualquer que tocasse esse CNPJ).
                supabase.table("empresa_whatsapp_autorizados").insert({
                    "empresa_id": empresa_id_db, "telefone": phone, "autorizado_por": None,
                }).execute()
                return empresa_id_db

            empresa_id = await _supabase_to_thread(_inserir_empresa_e_autorizacao)
            empresa_nome = dados_rf.get("nome", "")
            nome_exibicao = nome_fantasia or empresa_nome

            await e(
                f"✅ *Cadastro realizado com sucesso!*\n\n"
                f"🏢 *{nome_exibicao}* agora está na nossa base de parceiros.\n\n"
                "Deseja divulgar uma vaga agora? Responda *sim* ou *não*."
            )
            await _set_fluxo_async(conversa_id, {
                "etapa": "aguardando_criar_vaga",
                "cnpj": cnpj,
                "empresa_id": empresa_id,
                "empresa_nome": empresa_nome,
                "empresa_nome_exibicao": nome_exibicao,
            })
        else:
            dados_rf["correcao"] = texto
            await e(
                "Obrigado pela correção! Guardamos essa informação.\n\n"
                "Confirma o cadastro com a correção informada? Responda *sim* para confirmar:"
            )
            fluxo["dados_rf"] = dados_rf
            fluxo["etapa"] = "confirmando_cadastro_com_correcao"
            await _set_fluxo_async(conversa_id, fluxo)
        return

    # --- ETAPA: confirmando_cadastro_com_correcao ---
    if etapa == "confirmando_cadastro_com_correcao":
        t = texto.strip().lower()
        dados_rf = fluxo.get("dados_rf", {})
        cnpj = fluxo.get("cnpj", "")

        if t in _AFIRMATIVO_CONFIRMACAO:
            nome_fantasia = dados_rf.get("nome_fantasia") or None
            def _inserir_empresa_corrigida_e_autorizacao():
                emp_insert = supabase.table("empresas").insert({
                    "nome": dados_rf.get("nome"),
                    "nome_fantasia": nome_fantasia,
                    "cnpj": cnpj,
                    "email": dados_rf.get("email") or None,
                    "telefone": dados_rf.get("telefone") or None,
                    "endereco": dados_rf.get("endereco") or None,
                    "setor": dados_rf.get("setor") or None,
                    "porte": dados_rf.get("porte") or None,
                    "ativa": True,
                }).execute()
                empresa_id_db = emp_insert.data[0]["id"]
                # SEC-01 v2 (Plano 001): vincula este número como autorizado logo após
                # criar a empresa, antes de qualquer mensagem/estado — nenhuma empresa
                # nova fica com 0 números autorizados (janela que daria auto-bind pro
                # próximo número qualquer que tocasse esse CNPJ).
                supabase.table("empresa_whatsapp_autorizados").insert({
                    "empresa_id": empresa_id_db, "telefone": phone, "autorizado_por": None,
                }).execute()
                return empresa_id_db

            empresa_id = await _supabase_to_thread(_inserir_empresa_corrigida_e_autorizacao)
            empresa_nome = dados_rf.get("nome", "")
            nome_exibicao = nome_fantasia or empresa_nome

            await e(
                f"✅ *Cadastro realizado com sucesso!*\n\n"
                f"🏢 *{nome_exibicao}* agora está na nossa base.\n\n"
                "Deseja divulgar uma vaga agora? Responda *sim* ou *não*."
            )
            await _set_fluxo_async(conversa_id, {
                "etapa": "aguardando_criar_vaga",
                "cnpj": cnpj,
                "empresa_id": empresa_id,
                "empresa_nome": empresa_nome,
                "empresa_nome_exibicao": nome_exibicao,
            })
        else:
            await e("Entendido. Se precisar de ajuda, pode entrar em contato novamente. 👋")
            await _set_fluxo_async(conversa_id, {})
        return

    # --- ETAPA: aguardando_criar_vaga ---
    if etapa == "aguardando_criar_vaga":
        t = texto.strip().lower()
        empresa_id = fluxo.get("empresa_id")
        empresa_nome = fluxo.get("empresa_nome", "")
        nome_exibicao = fluxo.get("empresa_nome_exibicao") or empresa_nome

        if t in _AFIRMATIVO_CRIAR_VAGA:
            await e(
                "Ótimo! 🎯 Antes de gerar o link da vaga, preciso de algumas informações do *responsável pelo processo seletivo*.\n\n"
                "Qual é o *e-mail* para receber os currículos?\n"
                "(pode ser diferente do e-mail geral da empresa)"
            )
            await _set_fluxo_async(conversa_id, {
                "etapa": "coletando_email_responsavel",
                "empresa_id": empresa_id,
                "empresa_nome": empresa_nome,
                "empresa_nome_exibicao": nome_exibicao,
                "cnpj": fluxo.get("cnpj"),
            })
        else:
            await e(
                "Sem problema! O que deseja fazer?\n\n"
                f"{_MENU_ACOES_EMPRESA}"
            )
            await _set_fluxo_async(conversa_id, {
                "perfil": "empresa",
                "etapa": "menu_empresa_acoes",
                "cnpj": fluxo.get("cnpj"),
                "empresa_id": empresa_id,
                "empresa_nome": empresa_nome,
                "empresa_nome_exibicao": nome_exibicao,
            })
        return

    # --- ETAPA: coletando_email_responsavel ---
    if etapa == "coletando_email_responsavel":
        email_candidato = texto.strip()
        # Validação básica de e-mail
        if "@" not in email_candidato or "." not in email_candidato.split("@")[-1]:
            # S-WM-20 Task 5: e-mail inválido — antes só repetia o pedido.
            if await _escape_semantico_ou_none(
                texto, "empresa", etapa, conversa_id, phone, instance_name, token, lead_id,
                unidade_cuca,
            ):
                return
            await e(
                "⚠️ Esse e-mail não parece válido. Por favor, informe um e-mail no formato correto (ex: rh@empresa.com.br):"
            )
            return
        await e(
            f"Perfeito! E-mail registrado: *{email_candidato}*\n\n"
            "Agora informe o *telefone/WhatsApp do responsável* pela seleção:\n"
            "(com DDD, ex: 85999990000)"
        )
        await _set_fluxo_async(conversa_id, {
            **fluxo,
            "etapa": "coletando_telefone_responsavel",
            "email_responsavel": email_candidato,
        })
        return

    # --- ETAPA: coletando_telefone_responsavel ---
    if etapa == "coletando_telefone_responsavel":
        tel_digits = re.sub(r"\D", "", texto.strip())
        if len(tel_digits) < 10:
            # S-WM-20 Task 5: telefone inválido — antes só repetia o pedido.
            if await _escape_semantico_ou_none(
                texto, "empresa", etapa, conversa_id, phone, instance_name, token, lead_id,
                unidade_cuca,
            ):
                return
            await e(
                "⚠️ Telefone inválido. Por favor, informe o número com DDD (ex: 85999990000):"
            )
            return
        empresa_id = fluxo.get("empresa_id")
        empresa_nome = fluxo.get("empresa_nome", "")
        nome_exibicao = fluxo.get("empresa_nome_exibicao") or empresa_nome
        email_responsavel = fluxo.get("email_responsavel", "")
        # SQS-49: antes de enviar o link, perguntar qual tipo de divulgação
        await e(
            f"✅ Dados registrados!\n\n"
            f"📧 E-mail: {email_responsavel}\n"
            f"📱 Telefone: {tel_digits}\n\n"
            "Como deseja divulgar?\n\n"
            "1️⃣ *Criar uma vaga* — Para uma vaga específica com requisitos detalhados\n"
            "2️⃣ *Marcar seleção* — Processo seletivo com vários cargos e data definida\n\n"
            "Responda com *1* ou *2*."
        )
        await _set_fluxo_async(conversa_id, {
            "etapa": "escolhendo_tipo_vaga",
            "empresa_id": empresa_id,
            "empresa_nome": empresa_nome,
            "empresa_nome_exibicao": nome_exibicao,
            "cnpj": fluxo.get("cnpj"),
            "email_responsavel": email_responsavel,
            "telefone_responsavel": tel_digits,
            "perfil": "empresa",
        })
        return

    # --- ETAPA: escolhendo_tipo_vaga (SQS-49) ---
    if etapa == "escolhendo_tipo_vaga":
        t_tipo = texto.strip().lower()
        empresa_id = fluxo.get("empresa_id")
        email_responsavel = fluxo.get("email_responsavel", "")
        tel_digits = fluxo.get("telefone_responsavel", "")
        if t_tipo in ("1", "vaga", "criar", "criar vaga", "vaga normal"):
            link_vaga = _assinar_link_portal(
                "/empregabilidade/vagas/nova",
                {
                    "empresa_id": empresa_id,
                    "unidade_cuca": unidade_cuca,
                    "email_responsavel": email_responsavel,
                    "telefone_responsavel": tel_digits,
                },
                ttl_horas=_TTL_LINK_FORMULARIO_HORAS,
            )
            await e(
                "Ótimo! 🎯 Acesse o link abaixo para preencher os dados completos da vaga:\n\n"
                f"🔗 {link_vaga}\n\n"
                "Após o preenchimento, você receberá aqui o *número da vaga* e a confirmação. "
                "A vaga será revisada pela equipe do CUCA antes de ser publicada."
            )
            await _set_fluxo_async(conversa_id, {
                **fluxo,
                "etapa": "aguardando_retorno_vaga",
                "link_formulario_exp": _exp_link_formulario(),
            })
        elif t_tipo in ("2", "selecao", "seleção", "marcar", "marcar selecao", "marcar seleção", "evento"):
            link_selecao = _assinar_link_portal(
                "/empregabilidade/selecao/nova",
                {
                    "empresa_id": empresa_id,
                    "unidade_cuca": unidade_cuca,
                    "email_responsavel": email_responsavel,
                    "telefone_responsavel": tel_digits,
                },
                ttl_horas=_TTL_LINK_FORMULARIO_HORAS,
            )
            await e(
                "Ótimo! 📋 Acesse o link abaixo para registrar o processo seletivo:\n\n"
                f"🔗 {link_selecao}\n\n"
                "Você poderá informar as datas, horários e cargos disponíveis. "
                "Após o preenchimento, você receberá aqui a confirmação."
            )
            await _set_fluxo_async(conversa_id, {
                **fluxo,
                "etapa": "aguardando_retorno_selecao",
                "link_formulario_exp": _exp_link_formulario(),
            })
        else:
            # S-WM-20 Task 5: nem 1 nem 2 — antes só repetia o pedido para sempre.
            tratado = await _escape_semantico_ou_none(
                texto, "empresa", etapa, conversa_id, phone, instance_name, token, lead_id,
                unidade_cuca,
            )
            if not tratado:
                await e(
                    "Não entendi. Responda com *1* para criar uma vaga ou *2* para marcar seleção:"
                )
        return

    # --- ETAPA: aguardando_retorno_vaga (após link enviado) ---
    if etapa == "aguardando_retorno_vaga":
        # Verificar se o portal já notificou que a vaga foi criada
        fluxo_atual = await _get_fluxo_async(conversa_id)
        vaga_criada_id = fluxo_atual.get("vaga_criada_id")
        vaga_numero = fluxo_atual.get("vaga_numero")
        vaga_titulo = fluxo_atual.get("vaga_titulo", "")
        empresa_id = fluxo_atual.get("empresa_id")
        empresa_nome_exibicao = fluxo_atual.get("empresa_nome_exibicao") or fluxo_atual.get("empresa_nome", "")

        if vaga_criada_id:
            numero_ref = f"#{vaga_numero}" if vaga_numero else f"...{vaga_criada_id[-6:].upper()}"
            await e(
                f"✅ *Vaga cadastrada com sucesso!*\n\n"
                f"📋 *Título:* {vaga_titulo}\n"
                f"🔢 *Número da vaga:* {numero_ref}\n\n"
                "Guarde esse número para acompanhar as candidaturas aqui no WhatsApp.\n\n"
                "O que deseja fazer agora?\n\n"
                "1️⃣ Divulgar outra vaga\n"
                "2️⃣ Acompanhar candidatos desta vaga\n"
                "3️⃣ Encerrar\n\n"
                "Responda com *1*, *2* ou *3*."
            )
            _gravou = await _set_fluxo_async(conversa_id, {
                "etapa": "menu_pos_vaga",
                "empresa_id": empresa_id,
                "empresa_nome": fluxo_atual.get("empresa_nome", ""),
                "empresa_nome_exibicao": empresa_nome_exibicao,
                "cnpj": fluxo_atual.get("cnpj"),
                "ultima_vaga_id": vaga_criada_id,
            }, etapa_esperada="aguardando_retorno_vaga")
            # S-EMP-GES-11: a empresa respondeu antes do loop proativo — este caminho também
            # avisa o transbordo, mas só se "ganhou" a etapa (na corrida, um só dos dois avisa).
            if _gravou:
                await _avisar_transbordo_vaga_criada(
                    conversa_id, vaga_criada_id, empresa_nome_exibicao, vaga_titulo,
                    phone_number_id_origem=instance_name, unidade_cuca=None,
                )
        else:
            # Formulário ainda não preenchido — reenviar link como lembrete
            empresa_id = fluxo.get("empresa_id")
            link_vaga = _assinar_link_portal(
                "/empregabilidade/vagas/nova",
                {
                    "empresa_id": empresa_id,
                    "unidade_cuca": unidade_cuca,
                    "email_responsavel": fluxo.get("email_responsavel", ""),
                    "telefone_responsavel": fluxo.get("telefone_responsavel", ""),
                },
            )
            await e(
                "Ainda aguardando o preenchimento do formulário de vaga. 🕐\n\n"
                f"Caso precise do link novamente:\n🔗 {link_vaga}\n\n"
                "Se precisar de ajuda, entre em contato com a equipe da unidade. 🤝"
            )
        return

    # --- ETAPA: menu_pos_vaga ---
    if etapa == "menu_pos_vaga":
        t = texto.strip().lower()
        empresa_id = fluxo.get("empresa_id")
        empresa_nome = fluxo.get("empresa_nome_exibicao") or fluxo.get("empresa_nome", "")

        if t in ("1", "divulgar", "divulgar outra vaga", "nova vaga", "criar", "cadastrar"):
            await e(
                "Ótimo! 🎯 Antes de gerar o link da vaga, preciso de algumas informações do *responsável pelo processo seletivo*.\n\n"
                "Qual é o *e-mail* para receber os currículos?\n"
                "(pode ser diferente do e-mail geral da empresa)"
            )
            await _set_fluxo_async(conversa_id, {
                "perfil": "empresa",
                "etapa": "coletando_email_responsavel",
                "empresa_id": empresa_id,
                "empresa_nome": fluxo.get("empresa_nome", ""),
                "empresa_nome_exibicao": empresa_nome,
                "cnpj": fluxo.get("cnpj"),
            })
        elif t in ("2", "acompanhar", "acompanhar candidatos", "candidatos", "status"):
            await _set_fluxo_async(conversa_id, {**fluxo, "etapa": "consulta_empresa"})
            await _processar_consulta_empresa("todas", phone, instance_name, token, fluxo, conversa_id)
        elif t in ("3", "encerrar", "finalizar", "tchau", "sair"):
            await _encerrar_fluxo(conversa_id, instance_name, token, phone, "empresa")
        else:
            tratado = await _escape_semantico_ou_none(
                texto, "empresa", etapa, conversa_id, phone, instance_name, token, lead_id,
                unidade_cuca,
            )
            if not tratado:
                await e(
                    "Não entendi. Escolha uma das opções:\n\n"
                    "1️⃣ Divulgar outra vaga\n"
                    "2️⃣ Acompanhar candidatos desta vaga\n"
                    "3️⃣ Encerrar\n\n"
                    "Responda com *1*, *2* ou *3*."
                )
        return

    # --- ETAPA: aguardando_retorno_selecao (após link enviado, BUG-01) ---
    if etapa == "aguardando_retorno_selecao":
        # Verificar se o portal já notificou que a seleção foi criada — mesmo campo
        # compartilhado com vaga (confirmado em empregabilidade_notify_loop:2679 e em
        # selecao/route.ts, que grava vaga_criada_id/vaga_numero/vaga_titulo também
        # para seleção por evento, SQS-49; não existe coluna "selecao_criada_id" própria)
        fluxo_atual = await _get_fluxo_async(conversa_id)
        selecao_criada_id = fluxo_atual.get("vaga_criada_id")
        selecao_numero = fluxo_atual.get("vaga_numero")
        selecao_titulo = fluxo_atual.get("vaga_titulo", "")
        empresa_id = fluxo_atual.get("empresa_id")
        empresa_nome_exibicao = fluxo_atual.get("empresa_nome_exibicao") or fluxo_atual.get("empresa_nome", "")

        if selecao_criada_id:
            numero_ref = f"#{selecao_numero}" if selecao_numero else f"...{selecao_criada_id[-6:].upper()}"
            await e(
                f"✅ *Processo seletivo cadastrado com sucesso!*\n\n"
                f"📋 *Título:* {selecao_titulo}\n"
                f"🔢 *Número de referência:* {numero_ref}\n\n"
                "Guarde essa referência para acompanhar as candidaturas aqui no WhatsApp.\n\n"
                "O que deseja fazer agora?\n\n"
                "1️⃣ Divulgar outra vaga\n"
                "2️⃣ Acompanhar candidatos desta seleção\n"
                "3️⃣ Encerrar\n\n"
                "Responda com *1*, *2* ou *3*."
            )
            _gravou = await _set_fluxo_async(conversa_id, {
                "etapa": "menu_pos_vaga",
                "empresa_id": empresa_id,
                "empresa_nome": fluxo_atual.get("empresa_nome", ""),
                "empresa_nome_exibicao": empresa_nome_exibicao,
                "cnpj": fluxo_atual.get("cnpj"),
                "ultima_vaga_id": selecao_criada_id,
            }, etapa_esperada="aguardando_retorno_selecao")
            # S-EMP-GES-11: mesmo aviso ao transbordo do caso "vaga" acima.
            if _gravou:
                await _avisar_transbordo_vaga_criada(
                    conversa_id, selecao_criada_id, empresa_nome_exibicao, selecao_titulo,
                    phone_number_id_origem=instance_name, unidade_cuca=None,
                )
        else:
            # Formulário ainda não preenchido — reenviar link como lembrete
            empresa_id = fluxo.get("empresa_id")
            link_selecao = _assinar_link_portal(
                "/empregabilidade/selecao/nova",
                {
                    "empresa_id": empresa_id,
                    "unidade_cuca": unidade_cuca,
                    "email_responsavel": fluxo.get("email_responsavel", ""),
                    "telefone_responsavel": fluxo.get("telefone_responsavel", ""),
                },
            )
            await e(
                "Ainda aguardando o preenchimento do formulário de seleção. 🕐\n\n"
                f"Caso precise do link novamente:\n🔗 {link_selecao}\n\n"
                "Se precisar de ajuda, entre em contato com a equipe da unidade. 🤝"
            )
        return

    # --- ETAPA: consulta_empresa ---
    if etapa in ("consulta_empresa", "empresa_ativa"):
        await _processar_consulta_empresa(texto, phone, instance_name, token, fluxo, conversa_id)
        return

    # Fallback — iniciar fluxo empresa
    await _set_fluxo_async(conversa_id, {"etapa": "solicitar_cnpj"})
    await _processar_empresa(texto, phone, instance_name, token, lead_id, conversa_id, unidade_cuca)


# ---------------------------------------------------------------------------
# Helper: lista vagas da empresa para edição ou cancelamento
# ---------------------------------------------------------------------------

def _consulta_vagas_selecionaveis(empresa_id: str, acao: str, *, excluir_tambem: tuple = ()):
    """S-ATD-04 (AC1): regra única de quais vagas a empresa pode escolher para editar ou cancelar.
    A listagem e a conferência da escolha partem desta mesma consulta, então uma vaga que não
    aparece na lista nunca é aceita, e vice-versa. `excluir_tambem` só estreita a regra (usado
    para montar a lista em grupos), nunca a amplia."""
    excluidos = list(_STATUS_EXCLUIDOS_ACAO_VAGA[acao]) + list(excluir_tambem)
    return supabase.table("vagas").select(
        "id, titulo, status, numero_vaga, created_at"
    ).eq("empresa_id", empresa_id).not_.in_("status", excluidos)


def _buscar_vagas_selecionaveis(empresa_id: str, acao: str) -> list[dict]:
    """AC2: até 10 vagas, da mais nova para a mais antiga.

    Quando a ação aceita vaga preenchida (cancelamento), as preenchidas vão para o fim da lista:
    primeiro as demais (aberta, pré-cadastro), depois as preenchidas, cada grupo da mais nova para
    a mais antiga. Assim uma vaga aberta antiga não fica de fora por causa de várias preenchidas
    mais novas. A edição não aceita preenchida, então segue com uma consulta só."""
    if _STATUS_FIM_DA_LISTA_ACAO in _STATUS_EXCLUIDOS_ACAO_VAGA[acao]:
        res = _consulta_vagas_selecionaveis(empresa_id, acao).order(
            "created_at", desc=True
        ).limit(_LIMITE_LISTA_VAGAS_ACAO).execute()
        return res.data or []

    res_ativas = _consulta_vagas_selecionaveis(
        empresa_id, acao, excluir_tambem=(_STATUS_FIM_DA_LISTA_ACAO,)
    ).order("created_at", desc=True).limit(_LIMITE_LISTA_VAGAS_ACAO).execute()
    ativas = res_ativas.data or []
    faltam = _LIMITE_LISTA_VAGAS_ACAO - len(ativas)
    if faltam <= 0:
        return ativas
    res_fim = _consulta_vagas_selecionaveis(empresa_id, acao).eq(
        "status", _STATUS_FIM_DA_LISTA_ACAO
    ).order("created_at", desc=True).limit(faltam).execute()
    return ativas + (res_fim.data or [])


def _vaga_selecionavel_por_id(empresa_id: str, acao: str, vaga_id: str) -> dict | None:
    """Confere, na hora da escolha, que a vaga ainda passa pela regra única (o status pode ter
    mudado entre o envio da lista e a resposta)."""
    res = _consulta_vagas_selecionaveis(empresa_id, acao).eq("id", vaga_id).limit(1).execute()
    dados = res.data or []
    return dados[0] if dados else None


def _resumo_vagas_listadas(vagas: list[dict]) -> list[dict]:
    """AC4: o que fica gravado no fluxo junto com a etapa. A posição na lista é o índice + 1."""
    return [
        {
            "id": v["id"],
            "numero_vaga": v.get("numero_vaga"),
            "titulo": v.get("titulo") or "",
            "status": v.get("status") or "",
        }
        for v in vagas
    ]


def _texto_lista_vagas_acao(acao: str, listadas: list[dict]) -> str:
    """AC3 e AC6: lista numerada pela posição, com a referência da vaga, e a instrução citando o
    que a lista mostra."""
    verbo = "editar" if acao == "edicao" else "cancelar"
    linhas = [f"📋 *Vagas que você pode {verbo}:*\n"]
    for posicao, v in enumerate(listadas, start=1):
        referencia = f" (#{v['numero_vaga']})" if v.get("numero_vaga") is not None else ""
        linhas.append(f"{posicao}. *{v['titulo']}*{referencia} — {v['status']}")
    exemplo_ref = next(
        (v["numero_vaga"] for v in listadas if v.get("numero_vaga") is not None), None
    )
    if exemplo_ref is not None:
        instrucao = (
            "Responda com o número da posição (ex.: *1*) ou o número da vaga "
            f"(ex.: *#{exemplo_ref}*)."
        )
    else:
        instrucao = "Responda com o número da posição (ex.: *1*)."
    linhas.append(f"\n{instrucao}")
    return "\n".join(linhas)


def _numero_da_escolha_vaga(texto: str) -> tuple[int | None, bool]:
    """AC5: extrai o número da resposta. Devolve (número, só_posição). Posição por extenso
    ("um", "primeira") só vale como posição, nunca como número de referência."""
    m = _REGEX_ESCOLHA_VAGA.search((texto or "").strip().lower())
    if m:
        return int(m.group(1)), False
    normalizado = _normalizar_texto_curto(texto)
    for prefixo in _PREFIXOS_ESCOLHA_POR_EXTENSO:
        if normalizado.startswith(prefixo):
            normalizado = normalizado[len(prefixo):]
            break
    posicao = _POSICAO_POR_EXTENSO.get(normalizado)
    if posicao is not None:
        return posicao, True
    return None, False


def _resolver_escolha_vaga(texto: str, listadas: list[dict]) -> tuple[bool, dict | None]:
    """AC5: devolve (veio_número, vaga_da_lista). Um número que é posição válida vale como
    posição, mesmo que também seja o `numero_vaga` de outra vaga da lista."""
    numero, so_posicao = _numero_da_escolha_vaga(texto)
    if numero is None:
        return False, None
    if 1 <= numero <= len(listadas):
        return True, listadas[numero - 1]
    if not so_posicao:
        for v in listadas:
            if v.get("numero_vaga") is not None and str(v["numero_vaga"]) == str(numero):
                return True, v
    return True, None


def _fluxo_sem_selecao_vaga(fluxo: dict) -> dict:
    """AC10: ao sair da etapa de seleção, a lista gravada e o contador de erros saem junto."""
    return {
        k: v for k, v in fluxo.items()
        if k not in (_CHAVE_VAGAS_LISTADAS_ACAO, _CHAVE_ERROS_SELECAO_VAGA)
    }


async def _avisar_sem_vagas_e_mostrar_menu(
    acao: str, fluxo: dict, instance_name: str, token: str, phone: str, conversa_id: str,
):
    """AC7: sem vaga para listar, a empresa volta ao menu dela em vez de ficar presa."""
    aviso = (
        "Você não tem vagas que possam ser editadas agora."
        if acao == "edicao"
        else "Você não tem vagas ativas para cancelar."
    )
    await _enviar(
        instance_name, token, phone,
        f"{aviso}\n\nO que deseja fazer?\n\n{_MENU_ACOES_EMPRESA}",
        conversa_id=conversa_id,
    )
    await _set_fluxo_async(conversa_id, _fluxo_menu_empresa(fluxo))


async def _listar_vagas_para_acao(
    empresa_id: str,
    instance_name: str,
    token: str,
    phone: str,
    acao: str,
    conversa_id: str,
    fluxo: dict,
):
    """Lista as vagas que a empresa pode editar ou cancelar e grava a etapa de seleção.

    S-ATD-04: a etapa de seleção só é gravada quando há vaga para listar (AC7), junto com a lista
    enviada (AC4) e o contador de erros zerado (AC10)."""
    vagas = await _supabase_to_thread(lambda: _buscar_vagas_selecionaveis(empresa_id, acao))
    listadas = _resumo_vagas_listadas(vagas)
    if not listadas:
        await _avisar_sem_vagas_e_mostrar_menu(acao, fluxo, instance_name, token, phone, conversa_id)
        return

    await _enviar(
        instance_name, token, phone, _texto_lista_vagas_acao(acao, listadas),
        conversa_id=conversa_id,
    )
    await _set_fluxo_async(conversa_id, {
        **_fluxo_sem_selecao_vaga(fluxo),
        "perfil": "empresa",
        "etapa": _ETAPA_SELECAO_ACAO_VAGA[acao],
        _CHAVE_VAGAS_LISTADAS_ACAO: listadas,
        _CHAVE_ERROS_SELECAO_VAGA: 0,
    })


async def _escolher_vaga_para_acao(
    *,
    acao: str,
    texto: str,
    fluxo: dict,
    etapa: str,
    conversa_id: str,
    phone: str,
    instance_name: str,
    token: str,
    lead_id: str,
    unidade_cuca: str,
) -> dict | None:
    """S-ATD-04: interpreta a resposta nas etapas de seleção de vaga.

    Devolve a vaga escolhida (ainda dentro da regra única) para o chamador seguir com a ação.
    Devolve None quando a mensagem já foi tratada aqui: pedido de atendente, saída pelo
    classificador, aviso de erro, oferta de saída ou transferência para a equipe (AC8, AC9)."""
    empresa_id = fluxo.get("empresa_id")
    listadas = fluxo.get(_CHAVE_VAGAS_LISTADAS_ACAO)
    if listadas is None:
        # Conversa que já estava nesta etapa antes da S-ATD-04: sem lista gravada, vale a lista
        # de agora, montada pela mesma regra.
        vagas = await _supabase_to_thread(lambda: _buscar_vagas_selecionaveis(empresa_id, acao))
        listadas = _resumo_vagas_listadas(vagas)
        if not listadas:
            await _avisar_sem_vagas_e_mostrar_menu(
                acao, fluxo, instance_name, token, phone, conversa_id,
            )
            return None
        fluxo = {**fluxo, _CHAVE_VAGAS_LISTADAS_ACAO: listadas}

    veio_numero, escolhida = _resolver_escolha_vaga(texto, listadas)
    if escolhida is not None:
        vaga = await _supabase_to_thread(
            lambda: _vaga_selecionavel_por_id(empresa_id, acao, escolhida["id"])
        )
        if vaga is not None:
            return vaga
    elif not veio_numero:
        if _normalizar_texto_curto(texto) in _PEDIDO_ATENDENTE_CURTO:
            # Resposta à oferta do AC9 ("responda *atendente*"), sem chamar o classificador.
            await _set_fluxo_async(conversa_id, _fluxo_menu_empresa(fluxo))
            await _acionar_transbordo_empregabilidade(
                conversa_id=conversa_id, unidade_cuca=unidade_cuca,
                instance_name=instance_name, token=token, phone=phone, lead_id=lead_id,
                motivo="pedido_atendente_humano",
                mensagem_sucesso="Sua solicitação foi registrada. Em breve você será atendido por nossa equipe.",
            )
            return None
        # S-WM-20 Task 5: sem número, o classificador vê se a empresa mudou de assunto ou desistiu.
        if await _escape_semantico_ou_none(
            texto, "empresa", etapa, conversa_id, phone, instance_name, token, lead_id,
            unidade_cuca,
        ):
            return None

    # AC8: resposta inválida conta 1 erro (inclui vaga fora da lista, como a preenchida na
    # edição, AC11).
    erros = int(fluxo.get(_CHAVE_ERROS_SELECAO_VAGA) or 0) + 1
    if erros > _ERROS_SELECAO_VAGA_OFERTA_SAIDA:
        # AC9: depois da oferta de saída, a próxima resposta inválida vai para a equipe. A empresa
        # fica no menu dela, para não voltar a esta etapa quando a conversa retornar ao bot.
        await _set_fluxo_async(conversa_id, _fluxo_menu_empresa(fluxo))
        await _acionar_transbordo_empregabilidade(
            conversa_id=conversa_id, unidade_cuca=unidade_cuca,
            instance_name=instance_name, token=token, phone=phone, lead_id=lead_id,
            motivo="empresa_selecao_vaga_confusao",
            mensagem_sucesso="Sua solicitação foi registrada. Em breve você será atendido por nossa equipe.",
        )
        return None

    if erros >= _ERROS_SELECAO_VAGA_OFERTA_SAIDA:
        msg = _MSG_OFERTA_SAIDA_SELECAO_VAGA
    else:
        msg = f"Não encontrei essa vaga na lista. 🤔\n\n{_texto_lista_vagas_acao(acao, listadas)}"
    await _enviar(instance_name, token, phone, msg, conversa_id=conversa_id)
    await _set_fluxo_async(conversa_id, {**fluxo, _CHAVE_ERROS_SELECAO_VAGA: erros})
    return None


# ---------------------------------------------------------------------------
# Consulta de vagas pela empresa
# ---------------------------------------------------------------------------

async def _processar_consulta_empresa(
    texto: str,
    phone: str,
    instance_name: str,
    token: str,
    fluxo: dict,
    conversa_id: str,
):
    t = texto.strip().lower()
    empresa_id = fluxo.get("empresa_id")

    async def e(msg: str):
        await _enviar(instance_name, token, phone, msg, conversa_id=conversa_id)

    # Encerrar se pedido
    if _quer_encerrar(texto):
        await _encerrar_fluxo(conversa_id, instance_name, token, phone, "empresa")
        return

    # Buscar pelo número da vaga sequencial ou ref UUID
    match_vaga = _REGEX_NUMERO_VAGA_ISOLADO.search(texto)
    if match_vaga and empresa_id:
        num = match_vaga.group(1)

        def _buscar_vaga_e_candidatos():
            vagas_res = supabase.table("vagas").select(
                "id, titulo, status, total_vagas, numero_vaga, created_at"
            ).eq("empresa_id", empresa_id).execute()

            vaga_match = None
            for v in (vagas_res.data or []):
                if str(v.get("numero_vaga", "")) == num or v["id"][-6:].upper() in texto.upper():
                    vaga_match = v
                    break
            if not vaga_match:
                return None, 0
            cands = supabase.table("candidaturas").select("status", count="exact").eq("vaga_id", vaga_match["id"]).execute()
            return vaga_match, cands.count or 0

        vaga_match, total_cands = await _supabase_to_thread(_buscar_vaga_e_candidatos)

        if vaga_match:
            numero_ref = f"#{vaga_match['numero_vaga']}" if vaga_match.get("numero_vaga") else f"...{vaga_match['id'][-6:].upper()}"
            await e(
                f"📋 *Vaga {numero_ref}:* {vaga_match['titulo']}\n"
                f"📌 *Status:* {vaga_match['status']}\n"
                f"👥 *Candidatos:* {total_cands}\n\n"
                "Deseja ver outra vaga, criar uma nova ou encerrar?"
            )
        else:
            await e("Não encontrei essa vaga. Informe o número da vaga ou *todas* para listar.")
        return

    # Listar todas as vagas da empresa
    if empresa_id:
        def _listar_vagas_com_contagens():
            vagas_res = supabase.table("vagas").select(
                "id, titulo, status, total_vagas, numero_vaga"
            ).eq("empresa_id", empresa_id).order("numero_vaga", desc=False).limit(10).execute()
            vagas = vagas_res.data or []
            vaga_ids = [v["id"] for v in vagas]
            contagens = {vaga_id: 0 for vaga_id in vaga_ids}
            if vaga_ids:
                cands_res = supabase.table("candidaturas").select("vaga_id").in_("vaga_id", vaga_ids).execute()
                for cand in cands_res.data or []:
                    vaga_id = cand.get("vaga_id")
                    if vaga_id in contagens:
                        contagens[vaga_id] += 1
            return vagas, contagens

        vagas, contagens = await _supabase_to_thread(_listar_vagas_com_contagens)

        if not vagas:
            await e("Sua empresa ainda não tem vagas cadastradas. Deseja criar uma? Responda *sim*.")
            await _set_fluxo_async(conversa_id, {**fluxo, "etapa": "aguardando_criar_vaga"})
            return

        linhas = ["📋 *Suas vagas cadastradas:*\n"]
        for v in vagas:
            numero_ref = f"#{v['numero_vaga']}" if v.get("numero_vaga") else f"...{v['id'][-6:].upper()}"
            linhas.append(
                f"• {numero_ref} *{v['titulo']}* — {v['status']} ({contagens.get(v['id'], 0)} candidatos)"
            )
        linhas.append("\nInforme o *número* da vaga para ver detalhes, ou diga *encerrar*.")
        await e("\n".join(linhas))
    else:
        await e("Para consultar suas vagas, informe o *CNPJ* da empresa:")
        await _set_fluxo_async(conversa_id, {"etapa": "aguardando_cnpj"})


# ---------------------------------------------------------------------------
# Fluxo de CANDIDATO ATIVO
# ---------------------------------------------------------------------------

def _telefone_normalizado_para_comparacao(valor: str) -> str:
    """SEC-02: normaliza telefone pros 2 lados de uma comparação de posse
    (phone do webhook vs. candidaturas.telefone, que tem formatação
    inconsistente em produção — confirmado ao vivo 2026-07-29: 46 linhas
    puro-dígito, 78 com formatação tipo "(85) 92146-7046"). Reaproveita
    `normalizar_telefone` (campanhas_engine) em vez de reinventar — mesma
    regra (só dígitos, prefixo 55 se for BR sem DDI) já usada no restante
    do projeto."""
    from campanhas_engine import normalizar_telefone  # noqa: PLC0415
    if not valor:
        return ""
    return normalizar_telefone(valor)


async def _processar_candidato(
    texto: str,
    phone: str,
    instance_name: str,
    token: str,
    lead_id: str,
    conversa_id: str,
):
    fluxo = await _get_fluxo_async(conversa_id)
    etapa = fluxo.get("etapa", "solicitar_identificacao")

    async def e(msg: str):
        await _enviar(instance_name, token, phone, msg, conversa_id=conversa_id, lead_id=lead_id)

    # Encerramento — S-WM-20 Task 2: exclusão de "aguardando_id_candidato" removida.
    # Não havia justificativa documentada (diferente de S37C-03 em pos_candidatura, ou
    # das frases_nao_empresa em aguardando_cnpj) — era exatamente o bug 3 do relatório:
    # lead preso no estado sem conseguir sair mesmo dizendo "tchau"/"obrigado".
    if _quer_encerrar(texto):
        await _encerrar_fluxo(conversa_id, instance_name, token, phone, "candidato")
        return

    if etapa == "solicitar_identificacao":
        await e(
            "Para consultar sua candidatura, informe:\n\n"
            "• O *número da candidatura* recebido (6 caracteres, ex: AB12CD)\n"
            "• Seu *nome completo*\n"
            "• Ou o *telefone* cadastrado no momento da inscrição"
        )
        await _set_fluxo_async(conversa_id, {"etapa": "aguardando_id_candidato"})
        return

    if etapa == "aguardando_id_candidato":
        # S-WM-20 Task 3: escape hatch semântico antes do parser sintático —
        # bug 3 do relatório ("nao nao, sou uma empresa" não batia com
        # _quer_encerrar nem com o parser de CPF/ref/telefone/nome, caindo
        # sempre em "não encontrei candidatura").
        #
        # S-WM-20 Task 5 (migração pós-achado de QA): esta etapa tinha sua
        # própria cópia inline da lógica de escape, escrita antes de
        # `_escape_semantico_ou_none` existir como helper compartilhado — por
        # isso nunca ganhou o ajuste 3 (pergunta de confirmação antes de
        # trocar de rota). Migrada para usar o helper e ficar consistente com
        # as outras 14 etapas.
        if await _escape_semantico_ou_none(
            texto, "candidato", etapa, conversa_id, phone, instance_name, token, lead_id,
        ):
            return

        apenas_digitos = re.sub(r"\D", "", texto)
        texto_limpo = texto.strip()

        candidaturas_encontradas = []

        def _buscar_candidaturas_e_vagas():
            # Busca por nome (texto com espaço, 5+ chars) — SEC-02: nome sozinho não
            # basta, tem que bater também com o telefone de quem está perguntando
            # (mesma normalização dos 2 lados usada na busca por telefone abaixo).
            # Extraída para função porque também é usada como fallback do ramo de
            # código de referência abaixo (2026-09).
            def _buscar_por_nome():
                cand_res = supabase.table("candidaturas").select(
                    "id, status, vaga_id, created_at, observacoes, nome, telefone, email_enviado_em"
                ).ilike("nome", f"%{texto_limpo}%").order("created_at", desc=True).limit(5).execute()
                telefone_quem_pergunta = _telefone_normalizado_para_comparacao(phone)
                return [
                    c for c in (cand_res.data or [])
                    if _telefone_normalizado_para_comparacao(c.get("telefone") or "") == telefone_quem_pergunta
                ]

            candidaturas = []

            # Busca por CPF (histórico)
            if len(apenas_digitos) == 11:
                cand_pessoa = supabase.table("candidatos").select("id").eq("cpf", apenas_digitos).execute()
                ids_candidatos = [c["id"] for c in (cand_pessoa.data or [])]
                if ids_candidatos:
                    cand_res = supabase.table("candidaturas").select(
                        "id, status, vaga_id, created_at, observacoes, email_enviado_em"
                    ).in_("candidato_id", ids_candidatos).order("created_at", desc=True).limit(5).execute()
                    candidaturas = cand_res.data or []

            # Busca por número de candidatura (6 chars alfanuméricos) — aceita tanto a
            # mensagem inteira quanto o código embutido junto de outro texto (ex.: código
            # + nome na mesma mensagem, padrão comum de escrita real). 2026-09 (achado de
            # auditoria de conversas reais, 01/09): antes exigia match exato da string
            # inteira, o que falhava sempre que o usuário mandava código e nome juntos —
            # caía no ramo de busca por nome usando a string toda (código incluso) como
            # termo de ILIKE, que nunca batia.
            elif (match_ref := re.search(r"\b([A-Za-z0-9]{6})\b", texto_limpo)):
                ref = match_ref.group(1).upper()
                todas = supabase.table("candidaturas").select(
                    "id, status, vaga_id, created_at, observacoes, email_enviado_em"
                ).order("created_at", desc=True).limit(500).execute()
                candidaturas = [
                    c for c in (todas.data or [])
                    if c["id"].replace("-", "")[-6:].upper() == ref
                ]
                # Fallback pro ramo de nome: o token de 6 chars não bateu com nenhuma
                # candidatura real — pode ser um sobrenome comum de 6 letras (ex.:
                # "Santos"), não um código, então tenta buscar por nome antes de
                # desistir. Risco de falso-positivo já previsto no plano original
                # (STOP condition) — sem este fallback, "Maria da Silva Santos"
                # cairia no ramo de código por engano e nunca tentaria o nome.
                if not candidaturas and len(texto_limpo) >= 5 and " " in texto_limpo:
                    candidaturas = _buscar_por_nome()

            # Busca por telefone (10-11 dígitos) — SEC-02: só aceita se bater com quem
            # está perguntando. Normaliza os 2 lados (candidaturas.telefone tem
            # formatação inconsistente em produção) — por isso não dá pra filtrar
            # direto no banco com .eq(), traz um lote amplo e filtra em Python. O
            # `.limit()` aqui precisa cobrir a tabela inteira (mesmo padrão já usado
            # na busca por código de referência, algumas linhas acima) — um limit(5)
            # pego ANTES do filtro por telefone perderia a candidatura certa sempre
            # que ela não estiver entre as 5 mais recentes da tabela toda (a exibição
            # final já limita a 5 resultados, logo abaixo, depois do filtro).
            elif len(apenas_digitos) in (10, 11):
                telefone_quem_pergunta = _telefone_normalizado_para_comparacao(phone)
                cand_res = supabase.table("candidaturas").select(
                    "id, status, vaga_id, created_at, observacoes, telefone, email_enviado_em"
                ).order("created_at", desc=True).limit(500).execute()
                candidaturas = [
                    c for c in (cand_res.data or [])
                    if _telefone_normalizado_para_comparacao(c.get("telefone") or "") == telefone_quem_pergunta
                ]

            elif len(texto_limpo) >= 5 and " " in texto_limpo:
                candidaturas = _buscar_por_nome()

            vaga_ids = list({
                c["vaga_id"]
                for c in candidaturas[:5]
                if c.get("vaga_id")
            })
            titulos_por_vaga = {}
            if vaga_ids:
                vagas_res = supabase.table("vagas").select("id, titulo").in_("id", vaga_ids).execute()
                titulos_por_vaga = {
                    v["id"]: v.get("titulo", "Vaga")
                    for v in (vagas_res.data or [])
                }
            titulos = {
                c["id"]: titulos_por_vaga.get(c.get("vaga_id"), "Vaga")
                for c in candidaturas[:5]
            }
            return candidaturas, titulos

        candidaturas_encontradas, titulos_vagas = await _supabase_to_thread(_buscar_candidaturas_e_vagas)

        if not candidaturas_encontradas:
            await e(
                "Não encontrei candidatura com esse dado. 🔍\n\n"
                "Você pode tentar com:\n"
                "• *Número da candidatura* (6 caracteres, ex: AB12CD)\n"
                "• *Nome completo*\n"
                "• *Telefone* cadastrado\n\n"
                "Ou entre em contato diretamente com a unidade CUCA."
            )
            return

        linhas = ["📋 *Candidatura(s) encontrada(s):*\n"]
        for c in candidaturas_encontradas[:5]:
            titulo_vaga = titulos_vagas.get(c["id"], "Vaga")
            obs = c.get("observacoes") or ""
            if "banco_talentos" in obs:
                status_emoji = "⏳"
                status_label = "Em banco de talentos — aguardando oportunidade compatível"
            else:
                status_map = {
                    "pendente": ("⏳", "Pendente — em análise"),
                    "selecionado": ("✅", "Selecionado"),
                    "rejeitado": ("❌", "Não selecionado"),
                    "contratado": ("🎉", "Contratado"),
                }
                status_emoji, status_label = status_map.get(c.get("status", "pendente"), ("⏳", "Pendente"))
                # Demanda real (2026-08-29, verificado no caso Lara Sales/candidatura 64180A):
                # "pendente" sozinho não distingue quem já teve o currículo enviado pra empresa
                # de quem ainda não. Se já foi enviado (`email_enviado_em` preenchido), avisa —
                # é uma informação a mais, tranquiliza o candidato. Se NÃO foi enviado ainda,
                # não dizemos nada sobre isso (nunca "ainda não foi enviado") — só o "Pendente"
                # genérico, que já é a mensagem de hoje; não é uma alegação nova, é omissão do
                # que não teria valor informar.
                if c.get("status", "pendente") == "pendente" and c.get("email_enviado_em"):
                    status_label = "Pendente — currículo enviado para a empresa"
            linhas.append(
                f"{status_emoji} *{titulo_vaga}*\n"
                f"   Status: {status_label}\n"
                f"   Ref: {c['id'].replace('-','')[-6:].upper()}"
            )
        await e("\n".join(linhas))
        await e(
            "Deseja consultar outra candidatura ou encerrar?\n\n"
            "Responda com *outro* para nova consulta ou *encerrar* para finalizar."
        )
        await _set_fluxo_async(conversa_id, {"etapa": "candidato_consultado", "perfil": "candidato"})
        return

    # Estado consultado — oferecer nova consulta ou encerrar
    if etapa == "candidato_consultado":
        t = texto.strip().lower()
        if any(p in t for p in ("outro", "outra", "mais", "nova consulta", "consultar")):
            await e(
                "Informe o número da candidatura, nome completo ou telefone cadastrado:"
            )
            await _set_fluxo_async(conversa_id, {"etapa": "aguardando_id_candidato", "perfil": "candidato"})
        elif _tem_palavra_encerramento(texto):
            await e(
                "Fico feliz em ajudar. 😊\n\n"
                "Se quiser consultar outra candidatura, responda *outro*. "
                "Se quiser finalizar, responda *encerrar*."
            )
        else:
            # S-WM-20 Task 5: antes qualquer coisa que não fosse "outro/outra/
            # mais" encerrava direto — tenta o classificador semântico antes
            # (pode ser mudança de assunto, não necessariamente despedida).
            if not await _escape_semantico_ou_none(
                texto, "candidato", etapa, conversa_id, phone, instance_name, token, lead_id,
            ):
                await _encerrar_fluxo(conversa_id, instance_name, token, phone, "candidato")
        return

    # Fallback
    await _set_fluxo_async(conversa_id, {"perfil": "candidato", "etapa": "solicitar_identificacao"})
    await _processar_candidato(texto, phone, instance_name, token, lead_id, conversa_id)


# ---------------------------------------------------------------------------
# Fluxo de GRANDE PÚBLICO
# ---------------------------------------------------------------------------

_INTENCAO_BANCO_TALENTOS = {
    "nenhuma dessas", "nenhuma", "não encontrei", "nao encontrei",
    "guardar meu currículo", "guardar curriculo", "banco de talentos",
    "deixar currículo", "deixar curriculo", "quero me cadastrar",
    "não tem nada", "nao tem nada", "enviar currículo", "enviar curriculo",
    "mandar currículo", "mandar curriculo", "cadastrar currículo",
    "cadastrar curriculo", "opção 4", "opcao 4", "número 4", "numero 4",
    "menu 4", "opção quatro", "opcao quatro",
}


def _quer_banco_talentos(texto: str, etapa: str = "", fluxo: dict | None = None) -> bool:
    """Detecta correção de intenção para banco de talentos sem roubar opções válidas."""
    t = texto.strip().lower()
    # S-WM-20 Task 5: risco residual encontrado ao testar o fast-path quer_banco
    # de oferta_banco_talentos (apontado pelo @qa) — "não quero banco de talentos,
    # sou uma empresa" batia em "banco de talentos" aqui, ANTES de qualquer
    # dispatch por etapa, interceptando a mensagem antes mesmo do gate semântico
    # de oferta_banco_talentos ter chance de rodar.
    # Fix cuidadoso: alguns dos próprios gatilhos legítimos já contêm "não"/"nao"
    # por design ("não encontrei", "não tem nada") — um filtro cego de negação
    # quebraria esses casos. Em vez disso, remove os trechos que deram match e só
    # cancela se sobrar "não"/"nao" no resto da frase (negação de fato externa ao
    # gatilho, não parte dele).
    matched = [p for p in _INTENCAO_BANCO_TALENTOS if p in t]
    if matched:
        resto = t
        for p in matched:
            resto = resto.replace(p, "")
        if not any(neg in resto for neg in ("não", "nao")):
            return True

    # "4" puro é ambíguo em menus dinâmicos. Só redireciona se a etapa atual
    # não tiver uma opção 4 válida visível para o lead.
    if t not in ("4", "4.", "04"):
        return False

    fluxo = fluxo or {}
    if etapa == "listou_categorias" and "4" in (fluxo.get("mapa_categorias") or {}):
        return False
    if etapa == "listou_vagas" and "4" in (fluxo.get("mapa_vagas") or {}):
        return False
    if etapa == "aguardando_escolha_unidade" and len(fluxo.get("unidades_opcoes") or []) >= 4:
        return False
    if etapa == "listando_cargos_selecao" and len(fluxo.get("cargos_disponiveis") or []) >= 4:
        return False
    # S-EMP-AUD-023 passo 2: mesmas checagens para as etapas novas de cargo consolidado
    if etapa == "listou_cargos_consolidados" and "4" in (fluxo.get("mapa_cargos_consolidados") or {}):
        return False
    if etapa == "listou_ocorrencias_cargo" and "4" in (fluxo.get("mapa_ocorrencias") or {}):
        return False

    return etapa in {
        "inicio", "listou_categorias", "listou_vagas",
        "aguardando_escolha_unidade", "listando_cargos_selecao",
        "pos_candidatura", "candidatura_confirmada", "oferta_banco_talentos",
        "listou_cargos_consolidados", "listou_ocorrencias_cargo",
    }


async def _processar_publico(
    texto: str,
    phone: str,
    instance_name: str,
    token: str,
    lead_id: str,
    conversa_id: str,
    unidade_cuca: str,
    midia_url: str = "",
):
    fluxo = await _get_fluxo_async(conversa_id)
    etapa = fluxo.get("etapa", "inicio")
    t_lower = texto.strip().lower()

    # Helper local: envia e grava automaticamente no DB para exibição no painel
    async def e(msg: str):
        return await _enviar(instance_name, token, phone, msg, conversa_id=conversa_id, lead_id=lead_id)

    async def iniciar_banco_talentos():
        historico_aplicadas = list(fluxo.get("historico_vagas_aplicadas") or [])
        await e(
            "📁 *Banco de Talentos CUCA*\n\n"
            "Podemos cadastrar seu currículo no banco de talentos. "
            "Quando surgir uma vaga compatível com seu perfil, a equipe entrará em contato.\n\n"
            "Para continuar, preciso do seu *nome completo*:"
        )
        await _set_fluxo_async(conversa_id, {
            "perfil": "publico",
            "etapa": "coletando_nome_candidato",
            "banco_talentos": True,
            "historico_vagas_aplicadas": historico_aplicadas,
            "nome_candidato_prefill": fluxo.get("nome_candidato_prefill", ""),
        })

    if t_lower in ("voltar", "volta", "menu") and etapa in _ETAPA_ANTERIOR:
        if await _voltar_etapa_publico(
            fluxo=fluxo, etapa=etapa, conversa_id=conversa_id,
            instance_name=instance_name, token=token, phone=phone, lead_id=lead_id,
        ):
            return

    if etapa == "oferecendo_atendente_humano":
        if t_lower in _AFIRMATIVO_CONFIRMACAO:
            await _acionar_transbordo_empregabilidade(
                conversa_id=conversa_id, unidade_cuca=unidade_cuca,
                instance_name=instance_name, token=token, phone=phone, lead_id=lead_id,
                motivo="oferta_proativa_falhas",
                mensagem_sucesso="Sua solicitação foi registrada. Em breve você será atendido por nossa equipe.",
            )
            return
        if t_lower in _NEGATIVO_ATENDENTE_HUMANO:
            contexto = fluxo.get("_oferta_atendente_contexto") or {}
            fluxo_anterior = contexto.get("fluxo_anterior") or {}
            etapa_anterior = contexto.get("etapa_anterior") or fluxo_anterior.get("etapa", "inicio")
            await e("Tudo bem, seguimos por aqui.")
            await _set_fluxo_async(conversa_id, _fluxo_sem_falhas_atendente({
                **fluxo_anterior,
                "perfil": "publico",
                "etapa": etapa_anterior,
            }))
            return
        await e("Quer que eu chame nossa equipe para continuar o atendimento? Responda *sim* ou *não*.")
        return

    # Encerramento
    # S37C-03: pos_candidatura é tolerante — "obrigado", "valeu" não encerram o fluxo
    if _quer_encerrar(texto) and etapa not in (
        "coletando_nome_candidato", "pos_candidatura",
        "coletando_nome_curriculo_publico",
    ):
        await _encerrar_fluxo(conversa_id, instance_name, token, phone, "publico")
        return

    # SQS-53: correção de rota quando o lead escolheu vagas por engano e depois
    # expressa intenção de enviar currículo para o banco de talentos.
    if _quer_banco_talentos(texto, etapa, fluxo):
        await iniciar_banco_talentos()
        return

    # --- ETAPA: confirmando_interesse_vaga (S-EMP-CARD-01) ---
    # Depois do card da vaga: SIM segue o fluxo (re-entra na rota da vaga com
    # interesse_confirmado=True); NÃO desiste e cai em pos_candidatura (Concern 1).
    if etapa == "confirmando_interesse_vaga":
        # Achado em produção 2026-09-14 (conversa 742b26ee): a lead respondeu "Siim" 5 vezes
        # seguidas e recebeu 6 vezes a mesma pergunta — "sim" não é substring de "siim", o
        # escape semântico não resgata erro de digitação (ele só detecta sair/voltar/mudança de
        # assunto) e esta etapa não tinha contador de falhas. A única saída era dizer "não", que
        # CANCELA a candidatura que a pessoa estava tentando confirmar. As duas regex abaixo
        # toleram alongamento de letra, o vício de digitação mais comum no WhatsApp
        # ("siim", "simm", "sssim", "nãoo", "naaao").
        tem_negacao = any(p in t_lower for p in ("não", "nao", "naum")) or bool(
            re.search(r"\bn+[aã]+o+\b", t_lower)
        )
        quer_sim = not tem_negacao and (
            bool(re.search(r"\bs+i+m+\b", t_lower))
            or any(p in t_lower for p in ("sim", "quero", "bora", "aceito", "candidatar", "claro", "pode", "ok", "isso"))
        )
        if quer_sim:
            ocorrencia = {
                "vaga_id": fluxo.get("vaga_id_selecionada"),
                "cargo_titulo_original": fluxo.get("cargo_selecionado", ""),
                "tipo": "vaga_normal",
            }
            await _rotear_ocorrencia_escolhida(
                ocorrencia=ocorrencia,
                fila_restante=fluxo.get("fila_candidaturas_pendentes") or [],
                fluxo={**fluxo, "interesse_confirmado": True},
                conversa_id=conversa_id,
                instance_name=instance_name, token=token, phone=phone, lead_id=lead_id,
                usar_prefill=bool(fluxo.get("usar_prefill_interesse")),
            )
            return
        if tem_negacao:
            await e(
                "Sem problema! 😊 O que você prefere agora?\n"
                "👀 Ver *outras vagas* · 💼 Entrar no *banco de talentos* · ✖️ *Encerrar*"
            )
            await _set_fluxo_async(conversa_id, {
                "perfil": "publico",
                "etapa": "pos_candidatura",
                "historico_vagas_aplicadas": fluxo.get("historico_vagas_aplicadas") or [],
                "nome_candidato_prefill": fluxo.get("nome_candidato_prefill", ""),
            })
            return
        # Ambíguo: tenta o classificador semântico (anti-loop S-EMP-AUD-020);
        # se não for mudança de assunto, repete a pergunta sim/não.
        if await _escape_semantico_ou_none(
            texto, "publico", etapa, conversa_id, phone, instance_name, token, lead_id, unidade_cuca,
        ):
            return
        # Anti-loop: depois de `_LIMIAR_FALHAS_OFERTA_ATENDENTE` respostas que nem o parser nem o
        # classificador entenderam, oferece atendente humano em vez de repetir a pergunta pra
        # sempre (a etapa entrou em `_ETAPAS_OFERTA_ATENDENTE` junto com esta correção).
        if await _registrar_falha_e_oferecer_atendente(
            fluxo=fluxo, etapa=etapa, conversa_id=conversa_id,
            instance_name=instance_name, token=token, phone=phone, lead_id=lead_id,
        ):
            return
        await e(
            "Só pra confirmar: você quer se candidatar a esta vaga? 💜\n"
            "Responda *SIM* para enviar seu currículo, ou *NÃO* para ver outras vagas. 👀"
        )
        return

    # --- ETAPA: aguardando_confirmacao_candidatura ---
    # Verifica se o portal já registrou a candidatura e envia o número
    if etapa == "aguardando_confirmacao_candidatura":
        fluxo_atual = await _get_fluxo_async(conversa_id)
        candidatura_id = fluxo_atual.get("candidatura_criada_id")
        candidatura_codigo = fluxo_atual.get("candidatura_codigo")
        curriculo_publico_salvo = fluxo_atual.get("curriculo_publico_salvo")

        if candidatura_id or curriculo_publico_salvo:
            eh_banco_talentos = fluxo_atual.get("banco_talentos", False)
            if eh_banco_talentos:
                # 2026-09 (achado de auditoria de conversas reais, 01/09): a confirmação de
                # banco de talentos nunca mostrava o código de acompanhamento, ao contrário
                # da candidatura a vaga específica — usuário não sabia que podia consultar
                # depois. `candidatura_id` pode ser None quando só `curriculo_publico_salvo`
                # está presente (condição acima), por isso a linha só aparece com código.
                codigo_bt = (candidatura_id or "").replace("-", "")[-6:].upper()
                linha_codigo = f"\n\n🔢 *Número de acompanhamento:* *{codigo_bt}*" if codigo_bt else ""
                await e(
                    "✅ *Currículo salvo com sucesso!*\n\n"
                    "Seu currículo foi cadastrado no banco de talentos da rede CUCA. "
                    "Assim que surgir uma oportunidade compatível com seu perfil e área de interesse, "
                    f"nossa equipe entrará em contato diretamente por aqui. 🎯{linha_codigo}\n\n"
                    "Obrigado por confiar na CUCA!\n\n"
                    "Deseja ver as *vagas abertas* ou encerrar por aqui?\n"
                    "Responda *vagas* para ver oportunidades ou *encerrar*."
                )
                await _set_fluxo_async(conversa_id, {
                    "etapa": "candidatura_confirmada",
                    "perfil": "publico",
                })
            else:
                codigo = candidatura_codigo or candidatura_id.replace("-", "")[-6:].upper()
                # S-EMP-FSL-03: mensagem de sucesso + fila chaining + landing pos_candidatura
                # extraídos pra `_emitir_sucesso_candidatura_vaga`, reaproveitados pelo fluxo sem
                # link (que já tem o código em mãos, sem esperar o metadata do formulário).
                await _emitir_sucesso_candidatura_vaga(
                    codigo=codigo, fluxo_atual=fluxo_atual, conversa_id=conversa_id,
                    instance_name=instance_name, token=token, phone=phone, lead_id=lead_id,
                )
        else:
            tem_negacao = any(p in t_lower for p in ("não", "nao"))
            if not tem_negacao and any(
                p in t_lower for p in ("outra", "mais", "ver vagas", "outras vagas", "vagas", "vaga")
            ):
                await _set_fluxo_async(conversa_id, {
                    "perfil": "publico",
                    "etapa": "inicio",
                    "historico_vagas_aplicadas": fluxo_atual.get("historico_vagas_aplicadas") or [],
                    "nome_candidato_prefill": fluxo_atual.get("nome_candidato_prefill", ""),
                })
                await _processar_publico("vagas", phone, instance_name, token, lead_id, conversa_id, unidade_cuca)
                return

            if await _escape_semantico_ou_none(
                texto, "publico", etapa, conversa_id, phone, instance_name, token, lead_id, unidade_cuca,
            ):
                return

            # Ainda aguardando — link reenviado se necessário
            link_reenviado = fluxo_atual.get("link_candidatura", "")
            await e(
                "Ainda aguardando o envio do seu currículo. 🕐\n\n"
                f"{'Acesse o link para preencher: 🔗 ' + link_reenviado if link_reenviado else ''}\n\n"
                "Após o envio, você receberá aqui o número de acompanhamento."
            )
        return

    # --- ETAPA: candidatura_confirmada (S37C-06: alias de retrocompatibilidade) ---
    # Mantido para não quebrar leads que estavam nesta etapa durante o deploy.
    # Comportamento idêntico ao antigo — redireciona para pos_candidatura de forma transparente.
    if etapa == "candidatura_confirmada":
        if any(p in t_lower for p in ("outra", "mais", "ver vagas", "outras vagas", "vagas", "vaga")):
            await _set_fluxo_async(conversa_id, {
                "perfil": "publico",
                "etapa": "pos_candidatura",
                "historico_vagas_aplicadas": fluxo.get("historico_vagas_aplicadas") or [],
                "nome_candidato_prefill": fluxo.get("nome_candidato_prefill", ""),
            })
            await _processar_publico("vagas", phone, instance_name, token, lead_id, conversa_id, unidade_cuca)
        else:
            # S-WM-20 Task 5: antes qualquer coisa fora de "outra/vagas/mais"
            # encerrava direto — tenta o classificador semântico primeiro.
            if not await _escape_semantico_ou_none(
                texto, "publico", etapa, conversa_id, phone, instance_name, token, lead_id, unidade_cuca,
            ):
                await _encerrar_fluxo(conversa_id, instance_name, token, phone, "publico")
        return

    # --- ETAPA: pos_candidatura (S37C-01) ---
    if etapa == "pos_candidatura":
        tem_negacao = any(p in t_lower for p in ("não", "nao"))
        quer_mais_vagas = not tem_negacao and any(p in t_lower for p in (
            "outra", "mais", "ver vagas", "outras vagas", "vagas", "vaga", "sim", "quero", "ok"
        ))
        quer_encerrar_claro = any(p in t_lower for p in (
            "não", "nao", "encerrar", "tchau", "até mais", "até logo", "finalizar", "pode fechar"
        ))

        if quer_mais_vagas:
            # S37C-04/05: preserva histórico e prefill, reinicia listagem de vagas
            await _set_fluxo_async(conversa_id, {
                "perfil": "publico",
                "etapa": "inicio",
                "historico_vagas_aplicadas": fluxo.get("historico_vagas_aplicadas") or [],
                "nome_candidato_prefill": fluxo.get("nome_candidato_prefill", ""),
            })
            await _processar_publico("vagas", phone, instance_name, token, lead_id, conversa_id, unidade_cuca)
        elif quer_encerrar_claro:
            await _encerrar_fluxo(conversa_id, instance_name, token, phone, "publico")
        else:
            # S37C-03 + S-WM-20 Task 5: mensagem ambígua (ex: "obrigado",
            # "valeu") — antes de reapresentar as opções, tenta o classificador
            # semântico (pode ser uma mudança de assunto real, ex.: "na
            # verdade eu sou uma empresa", não apenas um agradecimento).
            if not await _escape_semantico_ou_none(
                texto, "publico", etapa, conversa_id, phone, instance_name, token, lead_id, unidade_cuca,
            ):
                await e(
                    "Fico feliz em ter ajudado! 😊\n\n"
                    "Ainda quer se candidatar a outra vaga?\n"
                    "Responda *outra* para ver mais vagas ou *encerrar* para finalizar."
                )
        return

    # --- ETAPA: oferta_banco_talentos ---
    if etapa == "oferta_banco_talentos":
        # S-WM-20 Task 5: risco residual apontado pelo @qa no gate da Task 3/4 —
        # "não quero banco de talentos, sou empresa" batia em "banco"/"talentos"
        # e disparava o fast-path antes de chegar ao gate semântico. Reproduzido
        # e confirmado real (ver Dev Agent Record). Fix: presença de negação
        # desativa o fast-path e deixa a decisão para o classificador semântico,
        # que lê a frase inteira em vez de uma palavra isolada.
        tem_negacao = any(p in t_lower for p in ("não", "nao"))
        quer_banco = not tem_negacao and any(
            p in t_lower for p in ("sim", "quero", "ok", "claro", "pode", "banco", "talentos", "cadastrar")
        )
        if quer_banco:
            await e("Para continuar, preciso do seu *nome completo*:")
            await _set_fluxo_async(conversa_id, {
                "perfil": "publico",
                "etapa": "coletando_nome_candidato",
                "banco_talentos": True,
                "historico_vagas_aplicadas": fluxo.get("historico_vagas_aplicadas") or [],
                "nome_candidato_prefill": fluxo.get("nome_candidato_prefill", ""),
            })
            return

        # S-WM-20 Task 3: gate semântico substitui a checagem de negação por
        # substring isolada (bug 5 do relatório: "nao nao, eu sou uma empresa
        # e gostava de subir uma vaga aqui" encerrava o fluxo por causa da
        # substring "nao", ignorando o resto da frase).
        #
        # S-WM-20 Task 5 (migração pós-achado de QA): esta etapa tinha sua
        # própria cópia inline da lógica de escape (com uma exclusão extra de
        # "banco_talentos" que o helper compartilhado não tem — nessa etapa
        # específica, se o classificador já detecta banco_talentos por vias
        # indiretas que o fast-path `quer_banco` não pegou, faz mais sentido
        # perguntar/confirmar do que simplesmente encerrar, que era o
        # comportamento anterior). Migrada para `_escape_semantico_ou_none`
        # para ganhar o ajuste 3 (pergunta de confirmação) e ficar consistente
        # com as outras 14 etapas.
        if await _escape_semantico_ou_none(
            texto, "publico", etapa, conversa_id, phone, instance_name, token, lead_id, unidade_cuca,
        ):
            return

        # S-EMP-AUD-043 (AC1/AC2): esta etapa tinha o comportamento mais agressivo do canal —
        # QUALQUER mensagem não reconhecida encerrava, mesmo já passando ilesa pela guarda de
        # `_escape_semantico_ou_none` acima (que só intercepta quando o classificador aciona
        # quer_sair). Caso real: se o classificador não acionasse quer_sair pra essa frase,
        # "tem previsão pra abrir?" cairia direto aqui e seria encerrada do mesmo jeito.
        # Pergunta sobre o assunto reapresenta a oferta com texto variado, não encerra — a lead
        # não fica presa porque o fast-path `quer_banco` no topo desta mesma etapa já trata um
        # "sim" na próxima mensagem normalmente.
        if _pergunta_generica_nao_e_saida(texto):
            await e(
                "Ainda não tenho mais detalhes sobre isso por aqui, mas te aviso assim que "
                "surgir novidade! 😊\n\nEnquanto isso, quer deixar seu currículo no nosso "
                "Banco de Talentos, pra eu te chamar quando aparecer uma vaga?"
            )
            return

        # Recusa ou mensagem ambígua → única despedida e encerramento
        await _encerrar_fluxo(conversa_id, instance_name, token, phone, "publico")
        return

    # --- ETAPA: coletando_nome_candidato ---
    if etapa == "coletando_nome_candidato":
        # S-WM-20 Task 5, categoria (b): qualquer texto é um nome "válido" —
        # não dá pra usar mudou_de_assunto (falso-positivo alto em nomes
        # incomuns). Checa só quer_sair, de alta precisão, antes de aceitar.
        if await _quer_sair_semantico(texto, "publico", etapa, conversa_id, phone, instance_name, token):
            return
        # S-EMP-AUD-024: fast-path literal antes de tratar como nome — ver
        # `_escape_literal_ou_none`.
        if await _escape_literal_ou_none(texto, conversa_id, phone, instance_name, token, lead_id, unidade_cuca):
            return
        nome_coletado = texto.strip()
        vaga_id_ref = fluxo.get("vaga_id_selecionada")
        eh_banco_talentos = fluxo.get("banco_talentos", False)

        # Decisão do Junior (2026-08-29): eliminada a opção de candidatura "pra outra
        # pessoa" — o lead só pode se candidatar por si mesmo. A pergunta "é pra você ou
        # pra outra pessoa?" (e as etapas confirmando_terceiro/coletando_nome_terceiro que
        # ela levava) saiu; toda candidatura segue direto como self. Evita, de quebra, o
        # bug de colisão de terceiros que a FSL-05 original ia corrigir — não existe mais
        # candidatura de terceiro pra colidir.
        await _finalizar_candidatura_self(
            instance_name, token, phone, conversa_id, fluxo,
            nome_coletado, phone, vaga_id_ref, eh_banco_talentos, lead_id=lead_id
        )
        return

    # --- ETAPA: coletando_nome_curriculo_publico (SQS-58, opção 5) ---
    if etapa == "coletando_nome_curriculo_publico":
        if await _quer_sair_semantico(texto, "publico", etapa, conversa_id, phone, instance_name, token):
            return
        # S-EMP-AUD-024: fast-path literal antes de tratar como nome.
        if await _escape_literal_ou_none(texto, conversa_id, phone, instance_name, token, lead_id, unidade_cuca):
            return
        nome_coletado = texto.strip()
        talent_id = _criar_ou_recuperar_talent_bank(nome_coletado, phone)
        link = _assinar_link_portal(
            "/empregabilidade/curriculo",
            {
                "nome": nome_coletado,
                "talent_id": talent_id,
                "conversa_id": conversa_id,
                # origem_tel só preenche o campo telefone por padrão no formulário —
                # o candidato pode trocar, não é mais validado como travamento (a
                # pedido do Junior: o link pode ser aberto de um telefone diferente
                # do que deve constar no currículo).
                "origem_tel": re.sub(r"\D", "", phone),
            },
            ttl_horas=24,
        )
        mensagem_link = (
            f"Perfeito, *{nome_coletado}*! 📝\n\n"
            f"Acesse o link abaixo pelo celular para montar seu currículo:\n\n"
            f"🔗 {link}\n\n"
            "Seu nome já vem preenchido. Preencha o restante (inclusive o telefone de contato — "
            "pode ser diferente deste WhatsApp, sem problema). Ao salvar, você recebe o PDF e o "
            "currículo já entra no banco de talentos da rede CUCA. ✅"
        )
        # Achado em produção 2026-08-13: ConnectTimeout esporádico pra Graph API
        # deixava o candidato "travado" — o fluxo avançava pra
        # aguardando_confirmacao_candidatura mesmo sem a mensagem nunca ter
        # saído (nenhum retry, resultado de `e()` nunca checado). Uma nova
        # mensagem do candidato ainda reenviaria o link (fallback já existente
        # em aguardando_confirmacao_candidatura), mas o candidato não tinha
        # motivo pra saber disso — o bot simplesmente parou de responder.
        # Retry único como mitigação de baixo risco (falha transitória de rede
        # costuma se resolver em segundos); não introduz busy-loop nem trava
        # a etapa se as duas tentativas falharem.
        enviado = await e(mensagem_link)
        if not enviado:
            logger.warning(
                "[curriculo_publico] Falha ao enviar link (1ª tentativa) para %s — retry único",
                phone[:6] + "****",
            )
            enviado = await e(mensagem_link)
            if not enviado:
                # Duas tentativas falharam. Não deixa a etapa em
                # coletando_nome_curriculo_publico — a próxima mensagem do
                # candidato seria mal-interpretada como um novo nome. Avança
                # para aguardando_confirmacao_candidatura mesmo assim: essa
                # etapa já reenvia `link_candidatura` na próxima mensagem
                # recebida (ver bloco "Ainda aguardando..." abaixo), servindo
                # de rede de segurança para esta falha de envio.
                logger.error(
                    "[curriculo_publico] Falha ao enviar link (2 tentativas) para %s — "
                    "avança etapa mesmo assim; link será reenviado na próxima mensagem "
                    "do candidato via fallback de aguardando_confirmacao_candidatura.",
                    phone[:6] + "****",
                )
        await _set_fluxo_async(conversa_id, {
            "perfil": "publico",
            "etapa": "aguardando_confirmacao_candidatura",
            "nome_candidato": nome_coletado,
            "link_candidatura": link,
            "banco_talentos": True,
            "talent_id": talent_id,
        })
        return

    # --- ETAPA: coletando_data_nascimento (S-EMP-FSL-03 + S-EMP-FSL-04) ---
    if etapa == "coletando_data_nascimento":
        if await _quer_sair_semantico(texto, "publico", etapa, conversa_id, phone, instance_name, token):
            return
        # Parser tolerante (S-EMP-FSL-04): data exata OU idade solta aproximada (1º de janeiro do
        # ano correspondente, marcada como aproximada). Texto que não parseia nenhuma das duas
        # formas guarda None — payload manda null, sem 500, sem corte fantasma.
        data_iso, aproximada = _data_nascimento_tolerante(texto)
        await _aplicar_data_nascimento_ou_ofertar_banco(
            e=e, conversa_id=conversa_id, fluxo=fluxo, data_iso=data_iso, aproximada=aproximada,
        )
        return

    # --- ETAPA: confirmando_reaproveitamento_dados (S-EMP-FSL-06) ---
    if etapa == "confirmando_reaproveitamento_dados":
        t_low_local = texto.strip().lower()
        # "quero atualizar" não é um "não" de PCD — checagem literal própria, mais o "não"
        # semântico de _interpretar_sim_nao como sinônimo de recusa.
        if "atualizar" in t_low_local or _interpretar_sim_nao(texto) is False:
            await e("Sem problema! Vamos atualizar.\n\nQual a sua *data de nascimento*? (ex: 25/03/2005)")
            await _set_fluxo_async(conversa_id, {
                **fluxo, "etapa": "coletando_data_nascimento",
                "_reaproveitamento_data_nascimento": "",
            })
            return
        if _interpretar_sim_nao(texto) is not True:
            await e(
                "Posso seguir com a data que já tenho? Responda *sim* pra confirmar ou "
                "*quero atualizar* pra informar de novo."
            )
            return
        # "sim" — usa a data reaproveitada, passando pela MESMA checagem de corte de idade que a
        # coleta nova usa (uma vaga que exige 18+ não pode ser furada só porque o dado é antigo).
        data_iso = fluxo.get("_reaproveitamento_data_nascimento") or ""
        await _aplicar_data_nascimento_ou_ofertar_banco(
            e=e, conversa_id=conversa_id,
            fluxo={**fluxo, "_reaproveitamento_data_nascimento": ""},
            data_iso=data_iso, aproximada=False,
        )
        return

    # --- ETAPA: oferta_banco_idade_fsl (S-EMP-FSL-04 + S-EMP-FSL-07) ---
    if etapa == "oferta_banco_idade_fsl":
        resp = _interpretar_sim_nao(texto)
        if resp is None:
            await e("Quer deixar seu currículo no *Banco de Talentos*? Responda *sim* ou *não*.")
            return
        if resp is True:
            # S-EMP-FSL-07 (AC5): com o flag ligado, reaproveita nome/data já coletados aqui
            # mesmo (não passou pelo formulário/link) — pula direto pra PCD, que ainda não tinha
            # sido perguntado (o corte de idade acontece ANTES do PCD). Com o flag desligado,
            # cai no fluxo de banco já existente (link, recoleta tudo) — comportamento de hoje.
            if await _fluxo_sem_link_ativo():
                await e(
                    "Sem problema! Vamos continuar por aqui mesmo. 🙌\n\n"
                    "Você é *PCD* (Pessoa com Deficiência)? Responda *sim* ou *não*."
                )
                await _set_fluxo_async(conversa_id, {**fluxo, "etapa": "coletando_pcd", "banco_talentos": True})
                return
            await iniciar_banco_talentos()
            return
        await e(
            "Sem problema! Quer ver outras vagas disponíveis?\n\n"
            "Responda *outra* para ver mais vagas ou *encerrar* para finalizar."
        )
        await _set_fluxo_async(conversa_id, {
            "perfil": "publico", "etapa": "pos_candidatura",
            "historico_vagas_aplicadas": fluxo.get("historico_vagas_aplicadas") or [],
            "nome_candidato_prefill": fluxo.get("nome_candidato") or fluxo.get("nome_candidato_prefill", ""),
        })
        return

    # --- ETAPA: coletando_pcd (S-EMP-FSL-03 + S-EMP-FSL-07) ---
    if etapa == "coletando_pcd":
        resp = _interpretar_sim_nao(texto)
        if resp is None:
            await e("Só pra confirmar: você é *PCD* (Pessoa com Deficiência)? Responda *sim* ou *não*.")
            return
        fluxo_pcd = {**fluxo, "pcd_candidato": resp}
        if fluxo_pcd.get("banco_talentos"):
            # S-EMP-FSL-07: banco de talentos escolhe áreas de interesse antes do currículo
            # (a candidatura de vaga vai direto pro currículo — não tem esse passo).
            linhas_areas = ["Show! 🙌 Agora escolha até *3 áreas* de interesse (número separado por vírgula, ex: 1,2,5):\n"]
            for idx_a, area in enumerate(_AREAS_INTERESSE_BANCO_TALENTOS, start=1):
                linhas_areas.append(f"{idx_a}. {area}")
            await e("\n".join(linhas_areas))
            await _set_fluxo_async(conversa_id, {**fluxo_pcd, "etapa": "escolhendo_areas_interesse"})
            return
        arquivo_existente = fluxo.get("arquivo_pendente_url") or fluxo.get("curriculo_r2_url")
        if arquivo_existente:
            await e("Recebi seu currículo! ✅ Quer usar esse mesmo? Responda *sim* ou *quero enviar outro*.")
        else:
            await e("Agora me envie seu *currículo* (PDF, Word, JPG ou PNG) — é só anexar aqui na conversa. 📎")
        await _set_fluxo_async(conversa_id, {**fluxo_pcd, "etapa": "coletando_ou_confirmando_curriculo"})
        return

    # --- ETAPA: escolhendo_areas_interesse (S-EMP-FSL-07) ---
    if etapa == "escolhendo_areas_interesse":
        escolhas_raw = re.findall(r"\d+", texto)
        areas_escolhidas: list[str] = []
        for n in escolhas_raw:
            idx = int(n) - 1
            if 0 <= idx < len(_AREAS_INTERESSE_BANCO_TALENTOS):
                area = _AREAS_INTERESSE_BANCO_TALENTOS[idx]
                if area not in areas_escolhidas:
                    areas_escolhidas.append(area)
            if len(areas_escolhidas) >= 3:
                break
        if not areas_escolhidas:
            if await _escape_semantico_ou_none(
                texto, "publico", etapa, conversa_id, phone, instance_name, token, lead_id, unidade_cuca,
            ):
                return
            linhas_re = ["Não entendi. Digite os números das áreas de interesse (até 3), separados por vírgula. Ex: *1,2,5*\n"]
            for idx_a, area in enumerate(_AREAS_INTERESSE_BANCO_TALENTOS, start=1):
                linhas_re.append(f"{idx_a}. {area}")
            await e("\n".join(linhas_re))
            return
        arquivo_existente = fluxo.get("arquivo_pendente_url") or fluxo.get("curriculo_r2_url")
        if arquivo_existente:
            await e("Recebi seu currículo! ✅ Quer usar esse mesmo? Responda *sim* ou *quero enviar outro*.")
        else:
            await e("Agora me envie seu *currículo* (PDF, Word, JPG ou PNG) — é só anexar aqui na conversa. 📎")
        await _set_fluxo_async(conversa_id, {
            **fluxo, "etapa": "coletando_ou_confirmando_curriculo", "area_interesse": areas_escolhidas,
        })
        return

    # --- ETAPA: coletando_ou_confirmando_curriculo (S-EMP-FSL-03 + S-EMP-FSL-07) ---
    if etapa == "coletando_ou_confirmando_curriculo":
        # Arquivo recém-anexado (a URL nova chega via FSL-02) — este é o currículo, finaliza.
        if midia_url:
            await _finalizar_coleta_curriculo_chat(
                instance_name, token, phone, conversa_id,
                {**fluxo, "arquivo_pendente_url": midia_url, "curriculo_r2_url": ""},
                lead_id=lead_id,
            )
            return
        arquivo_existente = fluxo.get("arquivo_pendente_url") or fluxo.get("curriculo_r2_url")
        resp = _interpretar_sim_nao(texto)
        # "quero enviar outro" (a resposta que a própria pergunta sugere) e variações são recusa
        # explícita — ver `_RESPOSTAS_TROCAR_CURRICULO`. Sem isto, caíam no ramo ambíguo abaixo
        # e repetiam a pergunta pra sempre.
        quer_trocar = any(
            re.search(rf"(?:^|\s){re.escape(p)}(?:\s|$|,|\.)", t_lower) for p in _RESPOSTAS_TROCAR_CURRICULO
        )
        if arquivo_existente and resp is True and not quer_trocar:
            await _finalizar_coleta_curriculo_chat(instance_name, token, phone, conversa_id, fluxo, lead_id=lead_id)
            return
        if arquivo_existente and resp is None and not quer_trocar:
            # Resposta ambígua ("pode ser", "esse aí") — NÃO descartar o currículo já recebido:
            # repergunta preservando o estado. Só um "não/quero enviar outro" explícito limpa.
            await e("Só confirmando: quer usar o currículo que já recebi? Responda *sim* ou *quero enviar outro*.")
            return
        # "quero enviar outro" / não explícito, ou nenhum arquivo ainda → pede o arquivo.
        await e("Sem problema! Me envie o currículo que você quer usar (PDF, Word, JPG ou PNG). 📎")
        await _set_fluxo_async(conversa_id, {
            **fluxo, "etapa": "coletando_ou_confirmando_curriculo",
            "arquivo_pendente_url": "", "curriculo_r2_url": "",
        })
        return

    # --- ETAPA: listando_cargos_selecao (SQS-49) ---
    # Candidato escolheu uma vaga do tipo selecao_evento e agora escolhe o(s) cargo(s)
    if etapa == "listando_cargos_selecao":
        cargos_disponiveis = fluxo.get("cargos_disponiveis", [])
        vaga_id_ref = fluxo.get("vaga_id_selecionada")
        escolhas_raw = re.findall(r"\d+", texto)
        cargos_escolhidos = []
        for n in escolhas_raw:
            idx = int(n) - 1
            if 0 <= idx < len(cargos_disponiveis):
                titulo = cargos_disponiveis[idx].get("titulo", "")
                if titulo:
                    cargos_escolhidos.append(titulo)
        if not cargos_escolhidos:
            # S-WM-20 Task 5: nenhum número reconhecido — antes só repetia a lista.
            if await _escape_semantico_ou_none(
                texto, "publico", etapa, conversa_id, phone, instance_name, token, lead_id, unidade_cuca,
            ):
                return
            if await _registrar_falha_e_oferecer_atendente(
                fluxo=fluxo, etapa=etapa, conversa_id=conversa_id,
                instance_name=instance_name, token=token, phone=phone, lead_id=lead_id,
            ):
                return
            linhas_re = ["Não entendi. Digite o número do cargo de interesse. Ex: *1*\n"]
            for idx_c, c in enumerate(cargos_disponiveis, start=1):
                linhas_re.append(f"{idx_c}️⃣ {c.get('titulo', '')}")
            linhas_re.append("\nDigite *menu* para ver outras opções.")
            await e("\n".join(linhas_re))
            return
        # SQS-56: `coleta_curriculo is False` desvia para confirmação de
        # presença (nome + telefone), sem passar por
        # coletando_nome_candidato/_enviar_link_candidatura. `is False`
        # explícito: qualquer valor que não seja False (None incluído)
        # mantém o comportamento atual. Lógica compartilhada com
        # `listou_ocorrencias_cargo` (S-EMP-AUD-023 passo 2) via
        # `_confirmar_cargos_selecao_evento`.
        await _confirmar_cargos_selecao_evento(
            fluxo=fluxo,
            vaga_id_ref=vaga_id_ref,
            cargos_escolhidos=cargos_escolhidos,
            coleta_curriculo=fluxo.get("coleta_curriculo") is not False,
            conversa_id=conversa_id,
            instance_name=instance_name, token=token, phone=phone, lead_id=lead_id,
        )
        return

    # --- ETAPA: confirmando_presenca_nome (SQS-56) ---
    if etapa == "confirmando_presenca_nome":
        # Campo de DADO livre (nome) — mesma variante de alta precisão usada
        # em coletando_nome_candidato: só honra quer_sair, nunca
        # mudou_de_assunto (nome incomum teria falso-positivo alto nesse sinal).
        # S-EMP-AUD-029: mensagem específica de desistência de convocação —
        # a genérica ("Boa sorte! 🎉") logo depois de "Você está
        # convocado(a)!" lê como se a recusa não tivesse sido ouvida.
        mensagem_desistencia_convocacao = (
            "Tudo bem, entendido! Sua resposta foi registrada e você não será mais "
            "aguardado(a) para esse processo seletivo.\n\n"
            "Se precisar de mais alguma coisa, é só chamar. Até logo! 👋"
        )
        if await _quer_sair_semantico(
            texto, "publico", etapa, conversa_id, phone, instance_name, token,
            mensagem_customizada=mensagem_desistencia_convocacao,
        ):
            return
        # S-EMP-AUD-024: fast-path literal antes de tratar como nome — tem
        # que vir antes da checagem de nome_invalido/tamanho, senão frases
        # de 2+ palavras ("quero ver vagas") passariam como nome válido.
        if await _escape_literal_ou_none(texto, conversa_id, phone, instance_name, token, lead_id, unidade_cuca):
            return

        texto_limpo = texto.strip()
        t_lower_nome = texto_limpo.lower()
        tentativas = fluxo.get("tentativas_confirmacao_presenca", 0)

        # AC6: uma afirmação isolada ("sim", "ok", "confirmar"...) não é um
        # nome — reconduz pedindo o nome completo, não registra.
        nome_invalido = (
            not texto_limpo
            or t_lower_nome in _AFIRMATIVO_CONFIRMACAO
            or len(texto_limpo.split()) < 2
        )
        if nome_invalido:
            tentativas += 1
            if tentativas >= 2:
                # AC9 gatilho (a): 2 respostas consecutivas não reconhecidas
                # na mesma etapa — transbordo imediato + pausa da IA.
                await _acionar_transbordo_empregabilidade(
                    conversa_id=conversa_id, unidade_cuca=unidade_cuca,
                    instance_name=instance_name, token=token, phone=phone, lead_id=lead_id,
                    motivo="selecao_presenca_confusao",
                    mensagem_sucesso="Sua solicitação foi registrada. Em breve você será atendido por nossa equipe.",
                )
                return
            await e(
                "Não consegui identificar seu nome completo. 🙏\n\n"
                "Para confirmar sua presença, digite seu *nome completo* (nome e sobrenome):"
            )
            await _set_fluxo_async(conversa_id, {**fluxo, "tentativas_confirmacao_presenca": tentativas})
            return

        await e(f"Obrigado, *{texto_limpo}*!\n\nAgora preciso do seu *telefone para contato* (com DDD):")
        await _set_fluxo_async(conversa_id, {
            **fluxo,
            "etapa": "confirmando_presenca_telefone",
            "nome_confirmacao_presenca": texto_limpo,
            "tentativas_confirmacao_presenca": 0,
        })
        return

    # --- ETAPA: confirmando_presenca_telefone (SQS-56) ---
    if etapa == "confirmando_presenca_telefone":
        from campanhas_engine import normalizar_telefone  # noqa: PLC0415
        from meta_adapter_outbound import _normalizar_telefone_br  # noqa: PLC0415

        digits_tel = re.sub(r"\D", "", texto)
        tel_com_ddi = normalizar_telefone(digits_tel) if digits_tel else ""
        local_tel = tel_com_ddi[2:] if tel_com_ddi.startswith("55") else tel_com_ddi

        # AC7: valida o FORMATO de celular antes de normalizar — o número
        # de 9 dígitos é obrigatório desde a resolução da Anatel de 2016.
        # _normalizar_telefone_br insere o "9" cegamente quando ausente,
        # o que criaria um "celular" falso a partir de um fixo (ex.:
        # 8532001234 → 85932001234) se não filtrarmos antes.
        mobile_valido = bool(local_tel) and (
            (len(local_tel) == 11 and local_tel[2] == "9")
            or (len(local_tel) == 10 and local_tel[2] in "6789")
        )
        tel_norm = _normalizar_telefone_br(tel_com_ddi) if mobile_valido else ""
        telefone_valido = mobile_valido and tel_norm.startswith("55") and len(tel_norm) == 13

        if not telefone_valido:
            # Parser determinístico falhou — tenta o classificador semântico
            # (mesmo padrão de listando_cargos_selecao/pos_candidatura) antes
            # de reexplicar; telefone tem formato verificável, então
            # _escape_semantico_ou_none (não _quer_sair_semantico) é o
            # correto aqui.
            if await _escape_semantico_ou_none(
                texto, "publico", etapa, conversa_id, phone, instance_name, token, lead_id, unidade_cuca,
            ):
                return
            tentativas_tel = fluxo.get("tentativas_confirmacao_presenca", 0) + 1
            if tentativas_tel >= 2:
                # AC9 gatilho (a)
                await _acionar_transbordo_empregabilidade(
                    conversa_id=conversa_id, unidade_cuca=unidade_cuca,
                    instance_name=instance_name, token=token, phone=phone, lead_id=lead_id,
                    motivo="selecao_presenca_confusao",
                    mensagem_sucesso="Sua solicitação foi registrada. Em breve você será atendido por nossa equipe.",
                )
                return
            await e(
                "Não consegui reconhecer esse telefone. 🙏\n\n"
                "Digite o telefone com DDD, só números (ex: 85999998888):"
            )
            await _set_fluxo_async(conversa_id, {**fluxo, "tentativas_confirmacao_presenca": tentativas_tel})
            return

        # AC8: só grava com nome E telefone — os dois já garantidos aqui.
        nome_final = fluxo.get("nome_confirmacao_presenca", "")
        cargos_finais = fluxo.get("cargos_escolhidos") or []
        vaga_id_final = fluxo.get("vaga_id_selecionada")
        empresa_nome_final = fluxo.get("empresa_nome_selecao", "")

        # candidaturas.telefone é a identidade (número do WhatsApp, igual a
        # todo o resto do fluxo) — telefone_contato é o número digitado
        # (Item 3 da análise de impacto da story). NUNCA status != "pendente".
        phone_local_grav = phone[2:] if phone.startswith("55") and len(phone) > 11 else phone

        def _gravar_presencas():
            gravados = []
            for cargo in (cargos_finais or [None]):
                # Mesmo guard anti-duplicidade de candidaturas/route.ts
                # (vaga_id, telefone, cargo_escolhido) — não há índice único
                # no banco para isso, então replica o check-then-insert.
                query_dup = supabase.table("candidaturas").select("id").eq(
                    "vaga_id", vaga_id_final
                ).eq("telefone", phone_local_grav)
                query_dup = query_dup.eq("cargo_escolhido", cargo) if cargo else query_dup.is_("cargo_escolhido", "null")
                existe = query_dup.limit(1).execute()
                if existe.data:
                    gravados.append(cargo)
                    continue
                supabase.table("candidaturas").insert({
                    "vaga_id": vaga_id_final,
                    "nome": nome_final,
                    "telefone": phone_local_grav,
                    "telefone_contato": tel_norm,
                    "cargo_escolhido": cargo,
                    "status": "pendente",
                    "confirmacao_presenca": "confirmado",
                    "unidade_cuca": unidade_cuca or None,
                }).execute()
                gravados.append(cargo)
            return gravados

        await _supabase_to_thread(_gravar_presencas)

        linhas_final = [f"✅ Presença confirmada, *{nome_final}*!\n"]
        if empresa_nome_final:
            linhas_final.append(f"Você está registrado(a) no processo seletivo *{empresa_nome_final}*.")

        # S-EMP-CARD-01: auto-encadeamento aposentado (vaga-a-vaga). Concluir a
        # presença sempre oferece outra/encerrar — nunca encadeia sozinho.
        linhas_final.append(
            "\nQuer continuar procurando outras vagas ou prefere encerrar por aqui?\n"
            "Responda *outra* para ver mais vagas ou *encerrar* para finalizar."
        )
        await e("\n".join(linhas_final))

        # AC10: reusa a mesma etapa pos_candidatura já existente (S37C-01)
        # para a pergunta "continuar ou encerrar" interpretada por IA — sem
        # duplicar lógica que já está madura e testada.
        await _set_fluxo_async(conversa_id, {
            "perfil": "publico",
            "etapa": "pos_candidatura",
            "historico_vagas_aplicadas": fluxo.get("historico_vagas_aplicadas") or [],
            "nome_candidato_prefill": nome_final,
        })
        return

    # --- ETAPA: listou_categorias (SQS-41 Ação 2.1) ---
    if etapa == "listou_categorias":
        mapa_cat = fluxo.get("mapa_categorias", {})
        match_cat = re.search(r"\b(\d{1,2})\b", texto)
        if match_cat and match_cat.group(1) in mapa_cat:
            cat_data = mapa_cat[match_cat.group(1)]
            meta_vagas = await _mostrar_vagas_da_categoria(
                instance_name, token, phone, conversa_id, lead_id, cat_data,
            )
            await _set_fluxo_async(conversa_id, {
                **_fluxo_sem_falhas_atendente(fluxo),
                "etapa": "listou_vagas",
                **meta_vagas,
            })
        else:
            # Re-exibe o menu de categorias
            if await _registrar_falha_e_oferecer_atendente(
                fluxo=fluxo, etapa=etapa, conversa_id=conversa_id,
                instance_name=instance_name, token=token, phone=phone, lead_id=lead_id,
            ):
                return
            await _mostrar_categorias(instance_name, token, phone, conversa_id, lead_id, mapa_cat)
        return

    # --- ETAPA: aguardando_escolha_unidade (SQS-41 Ação 2.3) ---
    if etapa == "aguardando_escolha_unidade":
        unidades_opcoes: list = fluxo.get("unidades_opcoes", [])
        vaga_id_global = fluxo.get("vaga_id_selecionada")
        match_unid = re.search(r"\b([1-5])\b", t_lower)
        if match_unid and unidades_opcoes:
            idx_escolha = int(match_unid.group(1)) - 1
            if 0 <= idx_escolha < len(unidades_opcoes):
                unidade_escolhida = unidades_opcoes[idx_escolha]
                unidade_id_escolhida: str = unidade_escolhida["id"]
                nome_prefill = fluxo.get("nome_candidato_prefill", "")
                novo_fluxo = {
                    **_fluxo_sem_falhas_atendente(fluxo),
                    "unidade_id_escolhida": unidade_id_escolhida,
                }
                if nome_prefill:
                    await _finalizar_candidatura_self(
                        instance_name, token, phone, conversa_id, novo_fluxo,
                        nome_prefill, phone, vaga_id_global, False, lead_id=lead_id
                    )
                else:
                    if await e("Para finalizar sua candidatura, preciso do seu *nome completo*:"):
                        await _set_fluxo_async(conversa_id, {
                            **novo_fluxo,
                            "etapa": "coletando_nome_candidato",
                            "banco_talentos": False,
                        })
                return
        # Resposta inválida — re-exibe as opções
        if await _escape_semantico_ou_none(
            texto, "publico", etapa, conversa_id, phone, instance_name, token, lead_id, unidade_cuca,
        ):
            return
        if await _registrar_falha_e_oferecer_atendente(
            fluxo=fluxo, etapa=etapa, conversa_id=conversa_id,
            instance_name=instance_name, token=token, phone=phone, lead_id=lead_id,
        ):
            return
        linhas_re_unid = [
            "Não entendi. Por favor, escolha a unidade CUCA mais próxima de você:\n"
        ]
        for idx_ru, u in enumerate(unidades_opcoes, start=1):
            linhas_re_unid.append(f"*{idx_ru}.* {u['nome']}")
        linhas_re_unid.append("\nDigite *menu* para ver outras opções.")
        await e("\n".join(linhas_re_unid))
        return

    # --- ETAPA: listou_cargos_consolidados (S-EMP-AUD-023 passo 2, Nível 1) ---
    if etapa == "listou_cargos_consolidados":
        mapa_cargos_fluxo = fluxo.get("mapa_cargos_consolidados", {})
        escolhas_raw_n1 = re.findall(r"\d+", texto)
        chaves_escolhidas = [n for n in escolhas_raw_n1 if n in mapa_cargos_fluxo]
        if chaves_escolhidas:
            # Achado do Junior (2026-08-28): quando um cargo escolhido tem só 1
            # ocorrência (1 empresa/vaga por trás), o Nível 2 não tem mais nada a
            # esclarecer pra esse cargo — o Nível 1 já mostrou empresa/unidade
            # nesse caso (`_mostrar_cargos_consolidados`). Confirmado o problema em
            # produção: 60% dos Níveis 2 mostrados eram esse caso, e 27,5% deles
            # geravam confusão visível (o lead reusava o número do Nível 1,
            # inválido na numeração própria do Nível 2, e travava o fluxo).
            #
            # Cargos com 1 ocorrência só entram direto na fila de roteamento
            # automático (mesmo mecanismo de `listou_ocorrencias_cargo`/regra 5).
            # Cargos com 2+ ocorrências continuam precisando do Nível 2 — mas
            # SÓ pra esses (não repete os de 1 ocorrência que já foram resolvidos).
            ocorrencias_auto: list[dict] = []
            chaves_precisam_nivel_2: list[str] = []
            for chave in chaves_escolhidas:
                grupo = mapa_cargos_fluxo.get(chave)
                if not grupo:
                    continue
                ocorrencias_grupo = grupo.get("ocorrencias") or []
                if len(ocorrencias_grupo) == 1:
                    ocorrencias_auto.append({**ocorrencias_grupo[0], "cargo_exibicao": grupo["cargo_exibicao"]})
                else:
                    chaves_precisam_nivel_2.append(chave)

            if not chaves_precisam_nivel_2:
                # Nenhum cargo escolhido precisa de Nível 2 — enfileira tudo e
                # roteia direto (caso confirmado como o mais comum, 60%).
                if ocorrencias_auto:
                    ocorrencia_escolhida = ocorrencias_auto[0]
                    # S-EMP-CARD-01: vaga-a-vaga — não enfileira as demais (limitar a 1).
                    fila_restante = []
                    await _rotear_ocorrencia_escolhida(
                        ocorrencia=ocorrencia_escolhida,
                        fila_restante=fila_restante,
                        fluxo=fluxo,
                        conversa_id=conversa_id,
                        instance_name=instance_name, token=token, phone=phone, lead_id=lead_id,
                        usar_prefill=True,
                    )
                    return

            # Pelo menos 1 cargo precisa de Nível 2 — mostra só pra esses.
            # Os de 1 ocorrência já resolvidos acima (`ocorrencias_auto`) ficam
            # guardados no fluxo pra serem enfileirados automaticamente depois
            # que o lead escolher no Nível 2 (ver `listou_ocorrencias_cargo`).
            meta_ocorrencias = await _mostrar_ocorrencias_cargo(
                instance_name, token, phone, conversa_id, lead_id, mapa_cargos_fluxo, chaves_precisam_nivel_2,
            )
            await _set_fluxo_async(conversa_id, {
                **_fluxo_sem_falhas_atendente(fluxo),
                "etapa": "listou_ocorrencias_cargo",
                **meta_ocorrencias,
                "ocorrencias_auto_pendentes": ocorrencias_auto,
            })
            return
        # S-EMP-AUD-024: escape semântico ligado desde o nascimento da etapa
        # (seção 5, regra 7 da story — não repetir o gap que a 024 corrigiu).
        if await _escape_semantico_ou_none(
            texto, "publico", etapa, conversa_id, phone, instance_name, token, lead_id, unidade_cuca,
        ):
            return
        if await _registrar_falha_e_oferecer_atendente(
            fluxo=fluxo, etapa=etapa, conversa_id=conversa_id,
            instance_name=instance_name, token=token, phone=phone, lead_id=lead_id,
        ):
            return
        await _mostrar_cargos_consolidados(instance_name, token, phone, conversa_id, lead_id, mapa_cargos_fluxo)
        return

    # --- ETAPA: listou_ocorrencias_cargo (S-EMP-AUD-023 passo 2, Nível 2) ---
    if etapa == "listou_ocorrencias_cargo":
        mapa_ocorrencias_fluxo = fluxo.get("mapa_ocorrencias", {})
        escolhas_raw_n2 = re.findall(r"\d+", texto)
        numeros_validos = [n for n in escolhas_raw_n2 if n in mapa_ocorrencias_fluxo]
        if not numeros_validos:
            if await _escape_semantico_ou_none(
                texto, "publico", etapa, conversa_id, phone, instance_name, token, lead_id, unidade_cuca,
            ):
                return
            if await _registrar_falha_e_oferecer_atendente(
                fluxo=fluxo, etapa=etapa, conversa_id=conversa_id,
                instance_name=instance_name, token=token, phone=phone, lead_id=lead_id,
            ):
                return
            await e(
                "Não entendi. Digite o *número* da vaga de interesse. Ex: *1*\n\n"
                "Digite *menu* para ver outras opções."
            )
            return

        # Seção 5, regra 5 (passo 3/5): a rota completa por tipo é processada
        # 1 ocorrência de cada vez, mas a fila agora encadeia automaticamente
        # as demais escolhas ao final de cada rota — não precisa mais o lead
        # escolher manualmente a próxima.
        ocorrencia_escolhida = mapa_ocorrencias_fluxo[numeros_validos[0]]
        # S-EMP-CARD-01: vaga-a-vaga — só a 1ª escolha vale; não enfileira as
        # demais nem os auto-pendentes (limitar a 1). O fim (pos_candidatura)
        # pergunta se quer outra vaga.
        fila_restante = []

        await _rotear_ocorrencia_escolhida(
            ocorrencia=ocorrencia_escolhida,
            fila_restante=fila_restante,
            fluxo=fluxo,
            conversa_id=conversa_id,
            instance_name=instance_name, token=token, phone=phone, lead_id=lead_id,
            usar_prefill=True,
        )
        return

    # Candidatos veem TODAS as vagas abertas de qualquer unidade.
    # unidade_destino controla apenas qual equipe CUCA gerencia a candidatura — não a visibilidade pública.
    def _buscar_vagas_abertas_e_candidaturas():
        # Ordem dos campos deliberada: "cargos_lista" antes de "tipo" evita
        # colisão de substring com a query de metadado avulso mais abaixo
        # (`"tipo, cargos_lista, coleta_curriculo"`) nos testes/mocks que
        # roteiam por conteúdo de `select_cols`.
        vagas_res = supabase.table("vagas").select(
            "id, titulo, tipo_contrato, salario, escolaridade_minima, total_vagas, faixa_etaria, setor, "
            "unidade_destino, cargos_lista, tipo, empresa_id, unidade_cuca"
        ).eq("status", "aberta").order("created_at", desc=True).limit(50).execute()
        vagas_db = vagas_res.data or []

        # HF37-06: Sincronizar com o banco — buscar vagas já candidatadas por este telefone
        # (captura candidaturas de sessões anteriores que não estão na memória da sessão atual)
        # Filtro de status feito em Python puro para evitar incompatibilidade com postgrest-py
        STATUS_INATIVOS = {"rejeitado", "cancelado", "excluido", "inativo"}
        # Remove todos os não-dígitos e normaliza: candidaturas são salvas sem o "55" do Brasil
        telefone_limpo = re.sub(r"\D", "", phone)
        if telefone_limpo.startswith("55") and len(telefone_limpo) > 11:
            telefone_limpo = telefone_limpo[2:]
        db_cands_res = supabase.table("candidaturas").select("vaga_id, status, cargo_escolhido").eq(
            "telefone", telefone_limpo
        ).execute()
        vagas_ids = set()
        # SQS-49: selecao_evento — rastrear cargos já inscritos por vaga (não ocultar a vaga inteira)
        cargos_por_vaga: dict[str, set] = {}
        for c in (db_cands_res.data or []):
            if not c.get("vaga_id") or c.get("status") in STATUS_INATIVOS:
                continue
            cargo = c.get("cargo_escolhido")
            if cargo:
                # candidatura com cargo: registra o cargo, não bloqueia a vaga inteira
                cargos_por_vaga.setdefault(c["vaga_id"], set()).add(cargo)
            else:
                # candidatura sem cargo (vaga_normal): bloqueia a vaga normalmente
                vagas_ids.add(c["vaga_id"])

        # S-EMP-AUD-023 passo 2: nome de empresa/unidade em lote, pro rótulo
        # do Nível 2 (seção 3) e resolução de unidade_cuca (seção 2.4). Nomes
        # de unidade são resolvidos SEM filtro de "ativo" — aqui é resolução
        # de rótulo, não oferta de escolha pro candidato (diferente da busca
        # em aguardando_escolha_unidade, que só oferece unidade ativa).
        empresa_ids = {v["empresa_id"] for v in vagas_db if v.get("empresa_id")}
        unidade_ids = set()
        for v in vagas_db:
            for campo in ("unidade_cuca", "unidade_destino"):
                valor = v.get(campo)
                if valor and _REGEX_UUID.match(valor):
                    unidade_ids.add(valor)

        empresas_por_id: dict[str, str] = {}
        if empresa_ids:
            emp_res = supabase.table("empresas").select("id, nome, nome_fantasia").in_(
                "id", list(empresa_ids)
            ).execute()
            for row in (emp_res.data or []):
                empresas_por_id[row["id"]] = row.get("nome_fantasia") or row.get("nome") or ""

        unidades_por_id: dict[str, str] = {}
        if unidade_ids:
            unid_res = supabase.table("unidades_cuca").select("id, nome").in_(
                "id", list(unidade_ids)
            ).execute()
            for row in (unid_res.data or []):
                unidades_por_id[row["id"]] = row.get("nome") or ""

        return vagas_db, vagas_ids, cargos_por_vaga, empresas_por_id, unidades_por_id

    (
        vagas, db_vagas_ids, db_cargos_por_vaga, empresas_por_id, unidades_por_id,
    ) = await _supabase_to_thread(_buscar_vagas_abertas_e_candidaturas)
    # Referência ao resultado NÃO filtrado — o motor de cargo consolidado faz
    # sua própria exclusão por ocorrência (pergunta 5 da story); o filtro
    # abaixo (`ids_excluir`, por vaga inteira) só serve à listagem antiga
    # (categoria/setor), mantida viva só pra conversas legadas em andamento.
    vagas_raw = vagas

    # S37C-04: Combinar histórico da sessão com IDs do banco e filtrar vagas
    historico_aplicadas = list(fluxo.get("historico_vagas_aplicadas") or [])
    ids_excluir = db_vagas_ids | set(historico_aplicadas)
    if ids_excluir:
        vagas = [v for v in vagas if v["id"] not in ids_excluir]

    # Intenção de banco de talentos
    if _quer_banco_talentos(texto, etapa, fluxo):
        await iniciar_banco_talentos()
        return

    # Verificar se quer se candidatar a vaga específica (por número sequencial, título ou "quero essa")
    vaga_id_ref = None
    match_num_seq = re.search(r"\b(\d{1,2})\b", texto)

    if etapa == "listou_vagas":
        mapa_vagas = fluxo.get("mapa_vagas", {})  # {"1": vaga_id, "2": vaga_id, ...}

        # Candidatura por número da lista (ex: "1", "2", "quero a 1")
        if match_num_seq:
            num_digitado = match_num_seq.group(1)
            if num_digitado in mapa_vagas:
                vaga_id_ref = mapa_vagas[num_digitado]

        # Candidatura por nome parcial da vaga
        if not vaga_id_ref:
            for v in vagas:
                titulo_lower = v["titulo"].lower()
                palavras = [p for p in titulo_lower.split() if len(p) > 3]
                if any(p in t_lower for p in palavras):
                    vaga_id_ref = v["id"]
                    break

        # "quero essa" → última vaga listada
        if not vaga_id_ref and ("quero essa" in t_lower or "candidatar" in t_lower or "quero" in t_lower):
            vaga_id_ref = fluxo.get("ultima_vaga_id")

    if vaga_id_ref:
        # SQS-49: verificar se vaga é selecao_evento antes de qualquer outra coisa
        def _buscar_meta_vaga_e_unidades():
            vaga_tipo_res = supabase.table("vagas").select(
                "tipo, cargos_lista, coleta_curriculo"
            ).eq("id", vaga_id_ref).maybe_single().execute()
            vaga_tipo = vaga_tipo_res.data or {}
            vaga_meta_db = next((v for v in vagas if v["id"] == vaga_id_ref), None)
            if not vaga_meta_db:
                _vr = supabase.table("vagas").select("id, unidade_destino").eq("id", vaga_id_ref).maybe_single().execute()
                vaga_meta_db = _vr.data or {}
            unidades = []
            if (vaga_meta_db or {}).get("unidade_destino", "") == "global":
                _unid_res = supabase.table("unidades_cuca").select("id, nome").eq("ativo", True).order("nome").execute()
                unidades = _unid_res.data or []
            return vaga_tipo, vaga_meta_db, unidades

        vaga_tipo, vaga_meta, unidades_disponiveis = await _supabase_to_thread(_buscar_meta_vaga_e_unidades)
        if vaga_tipo and vaga_tipo.get("tipo") == "selecao_evento":
            cargos = vaga_tipo.get("cargos_lista") or []
            # SQS-49: excluir cargos que o candidato já se inscreveu
            cargos_ja_inscritos = db_cargos_por_vaga.get(vaga_id_ref, set())
            cargos_disponiveis = [c for c in cargos if c.get("titulo") not in cargos_ja_inscritos]
            if cargos_disponiveis:
                linhas_cargos = [
                    "🎯 *Escolha o cargo para o qual deseja se candidatar:*\n",
                ]
                if cargos_ja_inscritos:
                    inscritos_txt = ", ".join(cargos_ja_inscritos)
                    linhas_cargos.append(f"_(Já inscrito: {inscritos_txt})_\n")
                for idx_c, cargo in enumerate(cargos_disponiveis, start=1):
                    qtd = cargo.get("quantidade", "")
                    faixa = cargo.get("faixa_etaria", "")
                    qtd_txt = f" · {qtd} vagas" if qtd else ""
                    faixa_txt = f" · {faixa}" if faixa else ""
                    linhas_cargos.append(f"*{idx_c}.* {cargo.get('titulo', '')}{qtd_txt}{faixa_txt}")
                linhas_cargos.append(
                    "\nDigite o *número* do cargo.\n"
                    "Digite *menu* para ver outras opções."
                )
                await _set_fluxo_async(conversa_id, {
                    **fluxo,
                    "etapa": "listando_cargos_selecao",
                    "vaga_id_selecionada": vaga_id_ref,
                    "cargos_disponiveis": cargos_disponiveis,
                    "historico_vagas_aplicadas": historico_aplicadas,
                    # SQS-56: guardado aqui (não recalculado depois) para a
                    # ramificação em listando_cargos_selecao. Checagem sempre
                    # "is False" — coluna é NOT NULL DEFAULT true, mas o `is`
                    # explícito garante que nunca vira o ramo novo por engano
                    # (fail-safe: qualquer coisa que não seja False literal
                    # mantém o comportamento atual, AC3/AC17).
                    "coleta_curriculo": vaga_tipo.get("coleta_curriculo", True),
                })
                await e("\n".join(linhas_cargos))
                return
            # Se não tiver cargos estruturados, cai no fluxo normal de candidatura

        # SQS-41 Ação 2.3: verificar se vaga é global antes de coletar nome/enviar link
        unidade_destino_vaga = (vaga_meta or {}).get("unidade_destino", "")

        if unidade_destino_vaga == "global":
            # Perguntar ao candidato qual unidade fica mais próxima
            linhas_unid = [
                "🌐 *Esta vaga é para toda a Rede CUCA!*\n\n"
                "Qual unidade fica mais próxima da sua residência?\n"
            ]
            for idx_u, u in enumerate(unidades_disponiveis, start=1):
                linhas_unid.append(f"*{idx_u}.* {u['nome']}")
            linhas_unid.append("\nDigite *menu* para ver outras opções.")
            if await e("\n".join(linhas_unid)):
                await _set_fluxo_async(conversa_id, {
                    **fluxo,
                    "etapa": "aguardando_escolha_unidade",
                    "vaga_id_selecionada": vaga_id_ref,
                    "banco_talentos": False,
                    "historico_vagas_aplicadas": historico_aplicadas,
                    "unidades_opcoes": unidades_disponiveis,
                })
            return

        # S37C-05: vaga com unidade definida — fluxo normal
        nome_prefill = fluxo.get("nome_candidato_prefill", "")
        if nome_prefill:
            await _finalizar_candidatura_self(
                instance_name, token, phone, conversa_id, fluxo,
                nome_prefill, phone, vaga_id_ref, False, lead_id=lead_id
            )
        else:
            if await e("Para finalizar sua candidatura, preciso do seu *nome completo*:"):
                await _set_fluxo_async(conversa_id, {
                    "perfil": "publico",
                    "etapa": "coletando_nome_candidato",
                    "vaga_id_selecionada": vaga_id_ref,
                    "banco_talentos": False,
                    "historico_vagas_aplicadas": historico_aplicadas,
                })
        return

    # S-EMP-AUD-023 passo 2: ponto de entrada novo (Nível 1, cargo
    # consolidado) substitui o menu por categoria/setor (SQS-41 Ação 2.1).
    # Usa `vagas_raw` (NÃO o `vagas` filtrado por vaga inteira acima) — o
    # motor de agrupamento já faz exclusão por ocorrência (pergunta 5 da
    # story), que é mais correta: o filtro por vaga inteira escondia TODOS os
    # cargos de uma seleção quando só 1 cargo dela já tinha sido aplicado.
    tipos_por_vaga_id = {v["id"]: v.get("tipo") for v in vagas_raw}
    historico_vaga_normal = {
        vid for vid in historico_aplicadas if tipos_por_vaga_id.get(vid) != "selecao_evento"
    }
    vagas_ja_candidatadas_sem_cargo = db_vagas_ids | historico_vaga_normal

    mapa_cargos_sem_ia = _construir_cargos_consolidados(
        vagas_raw, db_cargos_por_vaga, vagas_ja_candidatadas_sem_cargo,
        empresas_por_id, unidades_por_id,
    )
    # S-EMP-AUD-023 passo 4 (seção 8.1, passo 2): IA só entra pros títulos
    # que sobraram ambíguos depois do pré-passo barato acima — nunca troca a
    # listagem em si, só pode FUNDIR grupos que o pré-passo deixou separados.
    titulos_unicos_pos_pre_passo = [g["cargo_exibicao"] for g in mapa_cargos_sem_ia.values()]
    mapa_normalizacao_ia = await _normalizar_cargos_via_ia(titulos_unicos_pos_pre_passo)
    mapa_cargos = (
        _construir_cargos_consolidados(
            vagas_raw, db_cargos_por_vaga, vagas_ja_candidatadas_sem_cargo,
            empresas_por_id, unidades_por_id, mapa_normalizacao_ia=mapa_normalizacao_ia,
        )
        if mapa_normalizacao_ia else mapa_cargos_sem_ia
    )

    if not mapa_cargos:
        # HF37-06: distingue "sem vagas no sistema" de "candidato já aplicou a todas"
        if vagas_ja_candidatadas_sem_cargo or db_cargos_por_vaga:
            await e(
                "Você já se candidatou a todas as nossas vagas abertas no momento! 🎉\n\n"
                "Assim que novas oportunidades surgirem, entraremos em contato pelo WhatsApp.\n\n"
                "Deseja deixar seu currículo no banco de talentos para futuras vagas?\n"
                "Responda *sim* ou *não*."
            )
        else:
            await e(
                "No momento não há vagas abertas nesta unidade.\n"
                "Posso cadastrar seu currículo no banco de talentos para oportunidades futuras.\n\n"
                "Deseja? Responda *sim* ou *não*."
            )
        await _set_fluxo_async(conversa_id, {
            "perfil": "publico",
            "etapa": "oferta_banco_talentos",
            "historico_vagas_aplicadas": historico_aplicadas,
            "nome_candidato_prefill": fluxo.get("nome_candidato_prefill", ""),
        })
        return

    await _mostrar_cargos_consolidados(instance_name, token, phone, conversa_id, lead_id, mapa_cargos)
    await _set_fluxo_async(conversa_id, {
        "perfil": "publico",
        "etapa": "listou_cargos_consolidados",
        "mapa_cargos_consolidados": mapa_cargos,
        # HF37-02: propaga histórico para que ciclos seguintes não reofereçam vagas já aplicadas
        "historico_vagas_aplicadas": historico_aplicadas,
        "nome_candidato_prefill": fluxo.get("nome_candidato_prefill", ""),
    })


# ---------------------------------------------------------------------------
# S-EMP-FSL-03 — Fluxo do candidato 100% no WhatsApp (sem link): coleta no chat
# ---------------------------------------------------------------------------

_PALAVRAS_SIM_PCD = ("sim", "isso", "sou", "tenho", "positivo", "claro", "afirmativo", "pcd", "yes", "uhum", "aham")
_PALAVRAS_NAO_PCD = ("não", "nao", "negativo", "nunca", "jamais", "no")
# Achado em produção 2026-09-15: a etapa `coletando_ou_confirmando_curriculo` pede ao lead
# "Responda *sim* ou *quero enviar outro*" — mas `_interpretar_sim_nao` só conhece as listas
# acima, e "quero enviar outro" não bate em NENHUMA delas. O lead respondia exatamente a frase
# que o bot mandou responder e recebia a mesma pergunta de volta, indefinidamente (3 conversas
# afetadas, até 7 repetições seguidas). Estas palavras valem SÓ nessa etapa — deliberadamente
# fora de `_PALAVRAS_NAO_PCD`, que responde a "você é PCD?", onde "outro"/"trocar" não
# significam "não".
_RESPOSTAS_TROCAR_CURRICULO = ("outro", "outra", "novo", "nova", "trocar", "troca", "mudar", "atualizar", "substituir")

# S-EMP-FSL-07: as 10 áreas do Banco de Talentos — CÓPIA EXATA de `AREAS_INTERESSE`
# (candidatura/page.tsx:15), idêntica também ao classificador `talent_bank_matcher.py:22` e ao
# que já está gravado no banco (114 pessoas em "Serviços Gerais"). Não funde nem inventa rótulo —
# o filtro por área do Portal (`banco-talentos/page.tsx`) busca pela STRING COMPLETA; qualquer
# divergência quebraria o filtro em silêncio (mesmo bug que a S-EMP-AUD já flagrou uma vez com o
# cast de `area_interesse`).
_AREAS_INTERESSE_BANCO_TALENTOS = (
    "Serviços Gerais (limpeza, portaria, zeladoria)",
    "Construção Civil (pedreiro, ajudante, eletricista, encanador)",
    "Logística e Entregas (estoque, separação, entregador, motorista)",
    "Comércio e Vendas (vendedor, caixa, atendimento)",
    "Alimentação (cozinha, garçom, lanchonete)",
    "Tecnologia (suporte técnico, programação, dados)",
    "Criativo / Digital (design, vídeo, redes sociais)",
    "Beleza e Estética (barbeiro, manicure, cabeleireiro)",
    "Cuidados Pessoais (babá, cuidador de idosos)",
    "Administrativo / Escritório (recepção, auxiliar administrativo)",
)


_RE_DATA_BR = re.compile(r"\b(\d{1,2})[/\-.](\d{1,2})[/\-.](\d{4})\b")


def _data_br_para_iso(texto: str) -> str | None:
    """S-EMP-FSL-03: converte `DD/MM/AAAA` (e variações com `-`/`.`) → `YYYY-MM-DD`, o formato que
    a coluna `candidaturas.data_nascimento` (tipo `date`) espera — o mesmo que o `<input
    type="date">` do formulário manda. Mandar `DD/MM/AAAA` cru quebraria de duas formas: o portal
    faz `new Date(...)` (que lê MM/DD e vira Invalid Date, **desligando o corte de idade** — vira
    NaN < 18 = false) e o INSERT no Postgres daria erro de data. Retorna None se não parsear uma
    data válida (o parsing tolerante de "tenho 17"/idade aproximada é a FSL-04)."""
    m = _RE_DATA_BR.search(texto or "")
    if not m:
        return None
    dia, mes, ano = int(m.group(1)), int(m.group(2)), int(m.group(3))
    try:
        from datetime import date  # noqa: PLC0415
        return date(ano, mes, dia).isoformat()
    except ValueError:
        return None


_RE_PUNCTUACAO_DATA = re.compile(r"[/\-.]")
_RE_IDADE_SOLTA = re.compile(r"\b(\d{1,2})\b")


def _data_nascimento_tolerante(texto: str) -> tuple[str | None, bool]:
    """S-EMP-FSL-04: parser tolerante de data de nascimento. `DD/MM/AAAA` exato (via
    `_data_br_para_iso`) tem prioridade. Se não parsear e o texto tiver claramente uma tentativa
    de data (contém `/`, `-` ou `.` — ex.: "32/13/2020") NÃO cai pra idade solta: é melhor seguir
    sem data (None) do que adivinhar errado a partir de fragmentos de uma data mal digitada. Só
    interpreta como idade aproximada quando o texto não tem essa pontuação e traz um número
    plausível de idade (5-99) — ex.: "tenho 19", "19 anos", "19". A data aproximada usa 1º de
    janeiro do ano correspondente (mesma convenção do plano) e é marcada como tal, pra o
    complemento não-bloqueante (AC3) ser oferecido depois. Retorna (data_iso_ou_None, aproximada)."""
    exata = _data_br_para_iso(texto)
    if exata:
        return exata, False
    if _RE_PUNCTUACAO_DATA.search(texto or ""):
        return None, False
    m = _RE_IDADE_SOLTA.search(texto or "")
    if not m:
        return None, False
    idade = int(m.group(1))
    if not (5 <= idade <= 99):
        return None, False
    from datetime import date  # noqa: PLC0415
    ano_nascimento = date.today().year - idade
    return date(ano_nascimento, 1, 1).isoformat(), True


def _idade_a_partir_de_iso(data_iso: str | None) -> int | None:
    """Calcula a idade a partir de uma data ISO (`YYYY-MM-DD`) — mesma lógica do corte de idade
    do portal (`candidaturas/route.ts`: diferença de ano, ajustada se o aniversário deste ano
    ainda não chegou). Retorna None se `data_iso` for vazia/inválida (o chamador trata como "sem
    info suficiente pra decidir", não bloqueia)."""
    if not data_iso:
        return None
    try:
        from datetime import date  # noqa: PLC0415
        ano, mes, dia = (int(p) for p in data_iso.split("-"))
        nasc = date(ano, mes, dia)
    except (ValueError, TypeError):
        return None
    hoje = date.today()
    idade = hoje.year - nasc.year
    if (hoje.month, hoje.day) < (nasc.month, nasc.day):
        idade -= 1
    return idade


async def _vaga_exige_maioridade(vaga_id: str | None) -> bool:
    """S-EMP-FSL-04: replica a MESMA regra que o portal já aplica em `candidaturas/route.ts`
    (`faixa_etaria === "Maior de 18 anos"` — a única faixa com corte ativo hoje; "A partir de 14
    anos" não é reforçada no servidor). Fail-open (não bloquear) em erro de consulta: o portal
    continua sendo o gate real e aplicado no INSERT — esta checagem no chat é só antecipação de
    UX pra oferecer o banco de talentos com jeito, em vez de deixar o portal rejeitar seco."""
    if not vaga_id:
        return False
    try:
        def _query():
            return supabase.table("vagas").select("faixa_etaria").eq("id", vaga_id).maybe_single().execute()
        res = await _supabase_to_thread(_query)
        dado = getattr(res, "data", None) or {}
        return dado.get("faixa_etaria") == "Maior de 18 anos"
    except Exception:
        logger.warning("[fluxo-sem-link] Falha ao checar faixa etária da vaga %s", vaga_id, exc_info=True)
        return False


async def _aplicar_data_nascimento_ou_ofertar_banco(
    *, e, conversa_id: str, fluxo: dict, data_iso: str | None, aproximada: bool,
) -> None:
    """S-EMP-FSL-04/06: dado um `data_nascimento` já resolvido — coletado agora (FSL-04) OU
    reaproveitado de uma candidatura anterior (FSL-06) —, decide entre seguir pra PCD ou desviar
    pra oferta de Banco de Talentos por corte de idade. MESMA regra nos dois casos: uma vaga que
    exige 18+ não pode ser furada só porque o dado veio reaproveitado em vez de digitado agora.
    Extraído pra evitar duplicar a lógica de corte de idade entre `coletando_data_nascimento` e
    `confirmando_reaproveitamento_dados`."""
    vaga_id_atual = fluxo.get("vaga_id_selecionada")
    if data_iso and await _vaga_exige_maioridade(vaga_id_atual):
        idade = _idade_a_partir_de_iso(data_iso)
        if idade is not None and idade < 18:
            # S-EMP-AUD-026 resolvido na conversa: em vez do bloqueio seco que o formulário faz
            # hoje, oferece o Banco de Talentos com jeito. O "sim" em `oferta_banco_idade_fsl`
            # reaproveita nome/data já coletados aqui (S-EMP-FSL-07) em vez de recomeçar do zero.
            # S-EMP-FSL-08: observabilidade — quantas vezes o corte de idade desvia pro banco.
            logger.info(
                "[fluxo-sem-link][corte-idade] corte de idade acionado, desviando pro banco de "
                "talentos — conversa=%s vaga=%s idade=%s", conversa_id, vaga_id_atual, idade,
            )
            await e(
                "Entendo! 💙 Essa vaga específica pede idade mínima de 18 anos, então não "
                "consigo prosseguir com a candidatura pra ela agora.\n\n"
                "Mas você pode deixar seu currículo no nosso *Banco de Talentos* — quando "
                "surgir uma vaga compatível com seu perfil, a equipe entra em contato. Quer "
                "fazer isso? Responda *sim* ou *não*."
            )
            await _set_fluxo_async(conversa_id, {
                **fluxo, "etapa": "oferta_banco_idade_fsl",
                "data_nascimento": data_iso, "data_nascimento_aproximada": aproximada,
            })
            return
    await e("Entendido! Você é *PCD* (Pessoa com Deficiência)? Responda *sim* ou *não*.")
    await _set_fluxo_async(conversa_id, {
        **fluxo, "etapa": "coletando_pcd",
        "data_nascimento": data_iso, "data_nascimento_aproximada": aproximada,
    })


def _interpretar_sim_nao(texto: str) -> bool | None:
    """Interpreta uma resposta binária (sim/não) de forma tolerante a negação — mesmo idioma do
    resto do motor (ver `oferta_banco_talentos`): a negação tem prioridade (evita que "não sou"
    caia como "sou" por causa da palavra "sou"). Retorna True (sim), False (não) ou None (ambíguo,
    o chamador repergunta) — não é um `if texto == "sim"` ingênuo."""
    t = texto.strip().lower()
    if not t:
        return None
    if any(re.search(rf"(?:^|\s){re.escape(p)}(?:\s|$|,|\.)", t) for p in _PALAVRAS_NAO_PCD):
        return False
    if any(re.search(rf"(?:^|\s){re.escape(p)}(?:\s|$|,|\.)", t) for p in _PALAVRAS_SIM_PCD):
        return True
    return None


async def _baixar_anexo_bucket(caminho: str) -> bytes | None:
    """S-EMP-FSL-03: baixa o anexo do WhatsApp do bucket privado `anexos-conversas`. A S-WM-68
    guarda só o CAMINHO (não signed URL com TTL — ver `_subir_anexo_supabase`), então isso funciona
    a qualquer momento durante os 15 dias, mesmo que o lead demore vários turnos pra concluir.
    Retorna os bytes ou None (nunca levanta)."""
    if not caminho:
        return None
    try:
        def _download():
            return supabase.storage.from_("anexos-conversas").download(caminho)
        return await _supabase_to_thread(_download)
    except Exception:
        logger.warning("[fluxo-sem-link] Falha ao baixar anexo do bucket: %s", caminho, exc_info=True)
        return None


async def _emitir_sucesso_candidatura_vaga(
    *, codigo: str, fluxo_atual: dict, conversa_id: str,
    instance_name: str, token: str, phone: str, lead_id: str = "",
):
    """Mensagem de sucesso (código de acompanhamento) + encadeamento da fila de candidaturas
    (S-EMP-AUD-023) + landing em `pos_candidatura` (S37C). Extraído do handler
    `aguardando_confirmacao_candidatura` pra ser reaproveitado pelo fluxo sem link, que já tem o
    código em mãos (não espera o metadata do formulário). Comportamento idêntico ao do formulário."""
    async def e(msg: str):
        return await _enviar(instance_name, token, phone, msg, conversa_id=conversa_id, lead_id=lead_id)

    await e(
        f"🎉 *Candidatura recebida com sucesso!*\n\n"
        f"🔢 *Número de acompanhamento:* *{codigo}*\n\n"
        "Guarde esse número! Com ele você pode verificar o status da sua candidatura a qualquer momento. ✅"
    )
    # S-EMP-FSL-04 (AC3): data aproximada (idade solta, sem dia/mês exatos) → pede o complemento
    # como algo explicitamente NÃO obrigatório, sem travar nem recoletar nada. Escopo desta story é
    # só pedir (não existe hoje uma rota de update pra persistir uma resposta posterior — inventar
    # uma ficaria fora do que a story descreve; ver Dev Agent Record).
    if fluxo_atual.get("data_nascimento_aproximada"):
        await e(
            "Só um detalhe (não é obrigatório 🙂): você me disse só a idade — se quiser, "
            "me manda sua data de nascimento completa (ex: 25/03/2005) que eu deixo registrado. "
            "Pode ignorar também, sua candidatura já está garantida."
        )
    vaga_confirmada = fluxo_atual.get("vaga_id_selecionada")
    historico = list(fluxo_atual.get("historico_vagas_aplicadas") or [])
    if vaga_confirmada and vaga_confirmada not in historico:
        historico.append(vaga_confirmada)

    # S-EMP-CARD-01: auto-encadeamento de fila APOSENTADO (vaga-a-vaga, decisão
    # do Junior). A fila já nasce vazia na seleção (limitar a 1); aqui é
    # explícito: concluir 1 candidatura sempre oferece outra/encerrar, nunca
    # encadeia sozinho para uma próxima vaga.
    await e(
        "Deseja se candidatar a outra vaga da CUCA? 👀\n\n"
        "Responda *outra* para ver mais vagas ou *encerrar* para finalizar."
    )
    await _set_fluxo_async(conversa_id, {
        "etapa": "pos_candidatura",
        "perfil": "publico",
        "ultima_candidatura_codigo": codigo,
        "historico_vagas_aplicadas": historico,
        "nome_candidato_prefill": fluxo_atual.get("nome_candidato", ""),
    })


async def _com_decisao8(fazer, *, e, holding_msg: str, contexto: dict):
    """S-EMP-FSL-01 (decisão 8) + S-EMP-FSL-08 (observabilidade): 1ª tentativa curta; se
    transiente, avisa uma vez (`holding_msg`) e re-tenta por trás (`PORTAL_MAX_RETRIES` vezes).
    Compartilhado por `_finalizar_candidatura_chat` e `_finalizar_banco_talentos_chat` — extraído
    daqui pra não duplicar a lógica de retry NEM a observabilidade dela em 2 lugares. Loga o
    desfecho de qualquer retry que de fato aconteceu (recuperou ou esgotou) com `contexto`
    técnico (conversa_id, vaga_id, fase) — NUNCA dado pessoal (nome, telefone, conteúdo de
    arquivo), mesma cautela da S-EMP-AUD-034."""
    from empregabilidade_portal_client import (  # noqa: PLC0415
        PORTAL_TIMEOUT_PRIMEIRA_TENTATIVA_S, PORTAL_TIMEOUT_RETRY_S,
        PORTAL_MAX_RETRIES, PORTAL_RETRY_INTERVALO_S,
    )
    holding = {"enviado": False}
    res = await fazer(PORTAL_TIMEOUT_PRIMEIRA_TENTATIVA_S)
    tentativas = 0
    while res.deve_retentar and tentativas < PORTAL_MAX_RETRIES:
        if not holding["enviado"]:
            await e(holding_msg)
            holding["enviado"] = True
        await asyncio.sleep(PORTAL_RETRY_INTERVALO_S)
        res = await fazer(PORTAL_TIMEOUT_RETRY_S)
        tentativas += 1
    if tentativas > 0:
        if res.deve_retentar:
            logger.error(
                "[fluxo-sem-link][decisao8] retry esgotado (%s tentativas) — contexto=%s",
                tentativas, contexto,
            )
        else:
            logger.info(
                "[fluxo-sem-link][decisao8] recuperou após retry (%s tentativas) — contexto=%s",
                tentativas, contexto,
            )
    return res


async def _finalizar_candidatura_chat(
    instance_name: str, token: str, phone: str, conversa_id: str, fluxo: dict, lead_id: str = "",
):
    """Fecha a candidatura do fluxo sem link: sobe o currículo pro R2 permanente (baixando o anexo
    do bucket, se veio do WhatsApp) e cria a candidatura chamando a MESMA rota do formulário, com o
    payload idêntico. Orquestra a decisão 8 (mensagem de espera + re-tentar) em cima da
    classificação transiente que a FSL-01 entrega. Não levanta — sempre resolve a conversa."""
    from empregabilidade_portal_client import criar_candidatura, enviar_curriculo_para_r2  # noqa: PLC0415

    async def e(msg: str):
        return await _enviar(instance_name, token, phone, msg, conversa_id=conversa_id, lead_id=lead_id)

    vaga_id = fluxo.get("vaga_id_selecionada")
    holding_msg = "Estou finalizando sua candidatura, já te confirmo o número de acompanhamento. Só um instante… ⏳"
    # 1) Currículo → R2 permanente (só se veio do WhatsApp e ainda não está no R2)
    arquivo_cv_url = fluxo.get("curriculo_r2_url") or ""
    if not arquivo_cv_url:
        caminho = fluxo.get("arquivo_pendente_url") or ""
        if caminho:
            conteudo = await _baixar_anexo_bucket(caminho)
            if not conteudo:
                # Havia um currículo (o lead mandou), mas o download falhou — NÃO finalizar sem
                # ele (senão o lead ganharia código com CV perdido em silêncio). Pede pra reenviar.
                await e("Não consegui recuperar seu currículo agora. Pode reenviar aqui na conversa? 📎")
                await _set_fluxo_async(conversa_id, {**fluxo, "etapa": "coletando_ou_confirmando_curriculo", "arquivo_pendente_url": "", "curriculo_r2_url": ""})
                return
            # folder com o vaga_id — mesma forma do formulário (preserva o contexto Sentry da AUD-034)
            folder = f"candidaturas/{vaga_id}" if vaga_id else "candidaturas"
            up = await _com_decisao8(
                lambda t: enviar_curriculo_para_r2(conteudo, "curriculo", "", folder=folder, timeout_s=t),
                e=e, holding_msg=holding_msg,
                contexto={"conversa_id": conversa_id, "vaga_id": vaga_id, "fase": "upload_curriculo_vaga"},
            )
            if up.ok:
                arquivo_cv_url = (up.dado or {}).get("url", "")
            elif up.status == "rejeitado":
                # S-EMP-FSL-08: sem dado pessoal cru (sem nome de arquivo/nome do lead) — só
                # contexto técnico, mesma cautela da S-EMP-AUD-034.
                logger.warning(
                    "[fluxo-sem-link] Upload de currículo rejeitado (formato inválido) — "
                    "conversa=%s vaga=%s", conversa_id, vaga_id,
                )
                await e("Não consegui ler seu currículo (o formato pode estar inválido). Pode reenviar em *PDF, Word, JPG ou PNG*? 📎")
                await _set_fluxo_async(conversa_id, {**fluxo, "etapa": "coletando_ou_confirmando_curriculo", "arquivo_pendente_url": "", "curriculo_r2_url": ""})
                return
            else:
                # Retry já esgotado e logado dentro de `_com_decisao8` — aqui só a UX de saída.
                await e("Tive uma instabilidade técnica pra registrar seu currículo agora. Pode me mandar de novo em alguns minutos? 🙏")
                await _set_fluxo_async(conversa_id, {"perfil": "publico", "etapa": "inicio"})
                return

    # 2) Candidatura via portal — payload IDÊNTICO ao do formulário (herda as mesmas regras)
    # S-EMP-FSL-06 (achado @qa): `candidaturas.telefone` é gravado SEM o "55" em todo o resto do
    # sistema (formulário: candidatura/page.tsx `formatPhoneInit`; SQS-56: `phone_local_grav`
    # aqui mesmo, linha ~3793; checagem de "vagas já candidatadas":
    # `_buscar_vagas_abertas_e_candidaturas`). Sem esse strip, o telefone gravado aqui (chat)
    # nunca batia com o formato que as buscas por telefone (incluindo a de reaproveitamento da
    # FSL-06) esperam — same padrão de normalização usado em `:3793`.
    telefone_bruto = re.sub(r"\D", "", fluxo.get("telefone_candidato") or phone)
    telefone = telefone_bruto[2:] if telefone_bruto.startswith("55") and len(telefone_bruto) > 11 else telefone_bruto
    payload = {
        "vaga_id": fluxo.get("vaga_id_selecionada"),
        "nome": fluxo.get("nome_candidato"),
        "data_nascimento": fluxo.get("data_nascimento") or None,
        "telefone": telefone,
        "arquivo_cv_url": arquivo_cv_url or None,
        "conversa_id": conversa_id,
        # PCD: o formulário só grava pcd_tipo_candidato quando pcd_candidato=True; a coleta no chat
        # pergunta só o sim/não (não o tipo) — divergência documentada, tipo fica null (FSL-03).
        "pcd_candidato": bool(fluxo.get("pcd_candidato", False)),
        "observacoes": fluxo.get("observacoes") or None,
    }
    # cargos_escolhidos é load-bearing na dedup (vaga_id, telefone, cargo_escolhido) — sem ele,
    # seleção multi-cargo colapsaria numa linha só. Preserva a mesma forma que o link já mandava.
    cargos = fluxo.get("cargos_escolhidos") or []
    if cargos:
        payload["cargos_escolhidos"] = cargos
    elif fluxo.get("cargo_escolhido"):
        payload["cargo_escolhido"] = fluxo.get("cargo_escolhido")

    res = await _com_decisao8(
        lambda t: criar_candidatura(payload, timeout_s=t),
        e=e, holding_msg=holding_msg,
        contexto={"conversa_id": conversa_id, "vaga_id": vaga_id, "fase": "criar_candidatura_vaga"},
    )

    if res.ok:
        dado = res.dado or {}
        codigo = dado.get("codigo") or (dado.get("id") or "").replace("-", "")[-6:].upper()
        await _emitir_sucesso_candidatura_vaga(
            codigo=codigo,
            fluxo_atual={**fluxo, "candidatura_criada_id": dado.get("id")},
            conversa_id=conversa_id, instance_name=instance_name, token=token, phone=phone, lead_id=lead_id,
        )
        return
    if res.status == "ja_inscrito":
        await e(
            "Você já está inscrito nesta vaga com esse número. 😉\n\n"
            "Quer ver outras vagas? Responda *outra* ou *encerrar*."
        )
        await _set_fluxo_async(conversa_id, {
            "perfil": "publico", "etapa": "pos_candidatura",
            "nome_candidato_prefill": fluxo.get("nome_candidato", ""),
        })
        return
    if res.status == "rejeitado":
        # FSL-04 vai ramificar aqui pro corte de idade (400 "idade mínima"). Por ora, gentil.
        motivo = (res.dado or {}).get("error") or "não consegui concluir sua candidatura agora"
        # S-EMP-FSL-08: contexto técnico + motivo (mensagem de erro do portal, não dado pessoal).
        logger.warning(
            "[fluxo-sem-link] Candidatura rejeitada pelo portal — conversa=%s vaga=%s motivo=%s",
            conversa_id, vaga_id, motivo,
        )
        await e(f"{motivo}. Se achar que foi engano, me chame de novo por aqui. 🙏")
        await _set_fluxo_async(conversa_id, {"perfil": "publico", "etapa": "inicio"})
        return
    # retry esgotado (transiente persistente) — já logado dentro de `_com_decisao8`.
    await e("Estou com uma instabilidade técnica agora e não consegui finalizar. Pode tentar de novo em alguns minutos? 🙏")
    await _set_fluxo_async(conversa_id, {"perfil": "publico", "etapa": "inicio"})


async def _finalizar_banco_talentos_chat(
    instance_name: str, token: str, phone: str, conversa_id: str, fluxo: dict, lead_id: str = "",
):
    """S-EMP-FSL-07: fecha o cadastro no Banco de Talentos pelo chat — MESMA orquestração de
    upload/decisão-8 de `_finalizar_candidatura_chat` (FSL-03), mas grava via a MESMA rota
    `candidaturas` que o formulário já usa pro banco: `vaga_id=None` + `observacoes` contendo
    "banco_talentos" (ver `candidaturas/route.ts:178` — dispara o upsert em `talent_bank`
    automaticamente lá, sem o worker precisar chamar outra rota). `area_interesse` grava a
    string completa de cada área (`_AREAS_INTERESSE_BANCO_TALENTOS`, idêntica ao formulário) —
    é isso que faz o filtro por área do Portal encontrar quem respondeu pelo WhatsApp. Não
    levanta; sempre resolve a conversa."""
    from empregabilidade_portal_client import criar_candidatura, enviar_curriculo_para_r2  # noqa: PLC0415

    async def e(msg: str):
        return await _enviar(instance_name, token, phone, msg, conversa_id=conversa_id, lead_id=lead_id)

    holding_msg = "Estou finalizando seu cadastro no banco de talentos, já te confirmo. Só um instante… ⏳"

    # 1) Currículo → R2 permanente (mesmo mecanismo da FSL-03; folder "banco_talentos" quando não
    # há vaga_id, igual ao formulário: `fd.append("folder", \`candidaturas/${vagaId ||
    # "banco_talentos"}\`)`, candidatura/page.tsx:221)
    arquivo_cv_url = fluxo.get("curriculo_r2_url") or ""
    if not arquivo_cv_url:
        caminho = fluxo.get("arquivo_pendente_url") or ""
        if caminho:
            conteudo = await _baixar_anexo_bucket(caminho)
            if not conteudo:
                await e("Não consegui recuperar seu currículo agora. Pode reenviar aqui na conversa? 📎")
                await _set_fluxo_async(conversa_id, {**fluxo, "etapa": "coletando_ou_confirmando_curriculo", "arquivo_pendente_url": "", "curriculo_r2_url": ""})
                return
            up = await _com_decisao8(
                lambda t: enviar_curriculo_para_r2(conteudo, "curriculo", "", folder="candidaturas/banco_talentos", timeout_s=t),
                e=e, holding_msg=holding_msg,
                contexto={"conversa_id": conversa_id, "vaga_id": None, "fase": "upload_curriculo_banco"},
            )
            if up.ok:
                arquivo_cv_url = (up.dado or {}).get("url", "")
            elif up.status == "rejeitado":
                logger.warning(
                    "[fluxo-sem-link] Upload de currículo (banco de talentos) rejeitado — conversa=%s",
                    conversa_id,
                )
                await e("Não consegui ler seu currículo (o formato pode estar inválido). Pode reenviar em *PDF, Word, JPG ou PNG*? 📎")
                await _set_fluxo_async(conversa_id, {**fluxo, "etapa": "coletando_ou_confirmando_curriculo", "arquivo_pendente_url": "", "curriculo_r2_url": ""})
                return
            else:
                # Retry já esgotado e logado dentro de `_com_decisao8` — aqui só a UX de saída.
                await e("Tive uma instabilidade técnica pra registrar seu currículo agora. Pode me mandar de novo em alguns minutos? 🙏")
                await _set_fluxo_async(conversa_id, {"perfil": "publico", "etapa": "inicio"})
                return

    # 2) Cadastro via portal — mesma rota `candidaturas`, vaga_id=None + observacoes com
    # "banco_talentos" (é isso que o route.ts usa pra decidir upsertar em talent_bank)
    telefone_bruto = re.sub(r"\D", "", fluxo.get("telefone_candidato") or phone)
    telefone = telefone_bruto[2:] if telefone_bruto.startswith("55") and len(telefone_bruto) > 11 else telefone_bruto
    payload = {
        "vaga_id": None,
        "nome": fluxo.get("nome_candidato"),
        "data_nascimento": fluxo.get("data_nascimento") or None,
        "telefone": telefone,
        "arquivo_cv_url": arquivo_cv_url or None,
        "conversa_id": conversa_id,
        "pcd_candidato": bool(fluxo.get("pcd_candidato", False)),
        "observacoes": "banco_talentos: cadastro via WhatsApp",
        "area_interesse": fluxo.get("area_interesse") or [],
    }

    res = await _com_decisao8(
        lambda t: criar_candidatura(payload, timeout_s=t),
        e=e, holding_msg=holding_msg,
        contexto={"conversa_id": conversa_id, "vaga_id": None, "fase": "criar_candidatura_banco"},
    )

    if res.ok:
        # Mesma mensagem de sucesso que o formulário já usa pro banco de talentos (ver etapa
        # `aguardando_confirmacao_candidatura`, ramo `eh_banco_talentos`) — comportamento
        # idêntico, só que o worker já tem a confirmação em mãos, sem esperar o metadata.
        # 2026-09 (achado de auditoria de conversas reais, 01/09): agora inclui o código de
        # acompanhamento, mesmo padrão de extração do fluxo de vaga específica (`:4905-4906`).
        dado = res.dado or {}
        codigo_bt = dado.get("codigo") or (dado.get("id") or "").replace("-", "")[-6:].upper()
        linha_codigo = f"\n\n🔢 *Número de acompanhamento:* *{codigo_bt}*" if codigo_bt else ""
        await e(
            "✅ *Currículo salvo com sucesso!*\n\n"
            "Seu currículo foi cadastrado no banco de talentos da rede CUCA. "
            "Assim que surgir uma oportunidade compatível com seu perfil e área de interesse, "
            f"nossa equipe entrará em contato diretamente por aqui. 🎯{linha_codigo}\n\n"
            "Obrigado por confiar na CUCA!\n\n"
            "Deseja ver as *vagas abertas* ou encerrar por aqui?\n"
            "Responda *vagas* para ver oportunidades ou *encerrar*."
        )
        await _set_fluxo_async(conversa_id, {"etapa": "candidatura_confirmada", "perfil": "publico"})
        return
    if res.status == "ja_inscrito":
        # Ramo defensivo: sem `vaga_id`, a trava anti-duplicação de `candidaturas/route.ts`
        # (que exige `vaga_id && telefone`) não se aplica — o insert de banco de talentos não
        # deveria retornar 409 na prática. Mantido por simetria/robustez com o outro caminho.
        await e("Já temos seu currículo no banco de talentos. 😉")
        await _set_fluxo_async(conversa_id, {"perfil": "publico", "etapa": "pos_candidatura"})
        return
    if res.status == "rejeitado":
        motivo = (res.dado or {}).get("error") or "não consegui concluir seu cadastro agora"
        logger.warning(
            "[fluxo-sem-link] Cadastro no banco de talentos rejeitado pelo portal — conversa=%s motivo=%s",
            conversa_id, motivo,
        )
        await e(f"{motivo}. Se achar que foi engano, me chame de novo por aqui. 🙏")
        await _set_fluxo_async(conversa_id, {"perfil": "publico", "etapa": "inicio"})
        return
    # retry esgotado (transiente persistente) — já logado dentro de `_com_decisao8`.
    await e("Estou com uma instabilidade técnica agora e não consegui finalizar. Pode tentar de novo em alguns minutos? 🙏")
    await _set_fluxo_async(conversa_id, {"perfil": "publico", "etapa": "inicio"})


async def _finalizar_coleta_curriculo_chat(
    instance_name: str, token: str, phone: str, conversa_id: str, fluxo: dict, lead_id: str = "",
):
    """S-EMP-FSL-07: ponto de decisão entre finalizar candidatura de vaga (FSL-03) ou cadastro no
    banco de talentos (FSL-07) — o dado que diferencia é `banco_talentos`, já presente no fluxo
    desde a abertura da coleta (`_iniciar_coleta_chat`). Chamado pelos 2 pontos de
    `coletando_ou_confirmando_curriculo` que hoje finalizam a coleta, em vez de decidir o destino
    duas vezes."""
    if fluxo.get("banco_talentos"):
        await _finalizar_banco_talentos_chat(instance_name, token, phone, conversa_id, fluxo, lead_id=lead_id)
        return
    await _finalizar_candidatura_chat(instance_name, token, phone, conversa_id, fluxo, lead_id=lead_id)


def _data_iso_para_br(data_iso: str | None) -> str:
    """Formata `YYYY-MM-DD` pra `DD/MM/AAAA` (exibição na mensagem de reaproveitamento). Retorna
    a string original se não bater o formato esperado — nunca levanta."""
    if not data_iso:
        return ""
    partes = data_iso.split("-")
    if len(partes) != 3:
        return data_iso
    ano, mes, dia = partes
    return f"{dia}/{mes}/{ano}"


async def _buscar_dados_anteriores_self(telefone: str, nome: str) -> dict | None:
    """S-EMP-FSL-06: busca uma candidatura/registro de banco de talentos anterior pela chave da
    verdade (telefone + nome) — usada só no caminho self, pra oferecer reaproveitar em vez de
    recoletar do zero. Não tenta desambiguar homônimos que compartilham o mesmo número (buraco
    conhecido, aceito no plano): só considera um "match" quando o nome do registro bate
    (case-insensitive) com o nome que acabou de ser digitado agora — se não bater, trata como
    pessoa nova, sem oferecer nada (evita reaproveitar dado da pessoa errada). Olha primeiro
    `candidaturas` (mais completo — tem data + currículo), depois `talent_bank` como fallback.
    Nunca levanta; retorna None se não achar ou se a consulta falhar."""
    telefone_limpo = re.sub(r"\D", "", telefone or "")
    if telefone_limpo.startswith("55") and len(telefone_limpo) > 11:
        telefone_limpo = telefone_limpo[2:]
    nome_norm = (nome or "").strip().lower()
    if not telefone_limpo or not nome_norm:
        return None
    try:
        def _buscar():
            cand_res = supabase.table("candidaturas").select(
                "nome, data_nascimento, arquivo_cv_url"
            ).eq("telefone", telefone_limpo).order("created_at", desc=True).limit(5).execute()
            for linha in (cand_res.data or []):
                if (linha.get("nome") or "").strip().lower() == nome_norm:
                    return linha
            talent_res = supabase.table("talent_bank").select(
                "nome, data_nascimento, arquivo_cv_url"
            ).eq("telefone", telefone_limpo).order("created_at", desc=True).limit(5).execute()
            for linha in (talent_res.data or []):
                if (linha.get("nome") or "").strip().lower() == nome_norm:
                    return linha
            return None
        return await _supabase_to_thread(_buscar)
    except Exception:
        logger.warning("[fluxo-sem-link] Falha ao buscar dados anteriores pra reaproveitamento", exc_info=True)
        return None


async def _iniciar_coleta_chat(
    instance_name: str, token: str, phone: str, conversa_id: str, fluxo: dict,
    nome_candidato: str, telefone_origem: str, vaga_id: str | None, lead_id: str = "",
    banco_talentos: bool = False,
):
    """Abre a sequência de coleta no chat — self+vaga específica (FSL-03) OU banco de talentos
    (S-EMP-FSL-07, quando `banco_talentos=True` e `vaga_id=None`; as duas etapas seguintes,
    `coletando_data_nascimento`/`coletando_pcd`, são as MESMAS para os dois casos — só depois do
    PCD é que `banco_talentos` desvia pra `escolhendo_areas_interesse` em vez de ir direto pro
    currículo). Preserva o fluxo (spread) pra NÃO perder `fila_candidaturas_pendentes`,
    `cargos_escolhidos`, `arquivo_pendente_url`, `historico_vagas_aplicadas` etc. — o
    encadeamento de fila e a fidelidade do payload dependem disso."""
    async def e(msg: str):
        return await _enviar(instance_name, token, phone, msg, conversa_id=conversa_id, lead_id=lead_id)

    # S-EMP-FSL-06: currículo é sempre pré-carregado quietamente quando há um anterior — a etapa
    # de currículo da FSL-03 (coletando_ou_confirmando_curriculo) já sabe confirmar/substituir
    # sozinha, sem lógica nova. A DATA só é OFERECIDA explicitamente (com uma pergunta própria)
    # quando existe uma data anterior — é aí que a fricção de recoletar é real; PCD nunca é
    # reaproveitado (sempre repergunta, decisão do plano).
    dados_anteriores = await _buscar_dados_anteriores_self(telefone_origem or phone, nome_candidato)
    curriculo_previo = (dados_anteriores or {}).get("arquivo_cv_url") or ""
    data_previa = (dados_anteriores or {}).get("data_nascimento") or ""

    # S-EMP-FSL-06 (achado @qa): normaliza o "55" aqui, na origem — mesmo padrão de todo o resto
    # do sistema (formulário, SQS-56, checagem de "vagas já candidatadas"). `phone`/`telefone_origem`
    # sempre chegam com "55" (formato canônico da Meta, `_normalizar_telefone_br`); sem stripar,
    # `telefone_candidato` propagava o "55" pra `candidaturas.telefone` (via
    # `_finalizar_candidatura_chat`), quebrando qualquer busca posterior por telefone.
    _tel_candidato_bruto = re.sub(r"\D", "", telefone_origem or phone)
    telefone_candidato = (
        _tel_candidato_bruto[2:]
        if _tel_candidato_bruto.startswith("55") and len(_tel_candidato_bruto) > 11
        else _tel_candidato_bruto
    )

    fluxo_base = {
        **fluxo,
        "perfil": "publico",
        "nome_candidato": nome_candidato,
        "telefone_candidato": telefone_candidato,
        "vaga_id_selecionada": vaga_id,
        "banco_talentos": banco_talentos,
        **({"curriculo_r2_url": curriculo_previo} if curriculo_previo else {}),
    }

    if data_previa:
        await e(
            f"Perfeito, {nome_candidato}! 🙌 Já tenho sua data de nascimento de uma candidatura "
            f"anterior ({_data_iso_para_br(data_previa)}). Posso seguir com ela ou prefere "
            "atualizar?\n\nResponda *sim* pra confirmar ou *quero atualizar* pra informar de novo."
        )
        await _set_fluxo_async(conversa_id, {
            **fluxo_base,
            "etapa": "confirmando_reaproveitamento_dados",
            "_reaproveitamento_data_nascimento": data_previa,
        })
        return

    await e(
        f"Perfeito, {nome_candidato}! 🙌 Vou te fazer algumas perguntas rápidas aqui mesmo pra "
        "concluir sua candidatura — sem precisar de link.\n\n"
        "Primeiro: qual a sua *data de nascimento*? (ex: 25/03/2005)"
    )
    await _set_fluxo_async(conversa_id, {**fluxo_base, "etapa": "coletando_data_nascimento"})


async def _finalizar_candidatura_self(
    instance_name: str, token: str, phone: str, conversa_id: str, fluxo: dict,
    nome_candidato: str, telefone_origem: str, vaga_id: str | None, banco_talentos: bool,
    lead_id: str = "",
):
    """Ponto de decisão ÚNICO do caminho self: com o flag do fluxo sem link ligado E (vaga
    específica OU banco de talentos — S-EMP-FSL-07), coleta no chat; senão, envia o link
    exatamente como hoje. Centraliza o gate (em vez de espalhar o `if` pelos call sites) —
    quando desligado, encaminha pro `_enviar_link_candidatura` com os MESMOS args, então o
    caminho do link é provado idêntico. `vaga_id` e `banco_talentos` são mutualmente exclusivos
    na prática (`iniciar_banco_talentos()` sempre zera `vaga_id_selecionada`)."""
    if (vaga_id or banco_talentos) and await _fluxo_sem_link_ativo():
        await _iniciar_coleta_chat(
            instance_name, token, phone, conversa_id, fluxo,
            nome_candidato, telefone_origem, vaga_id, lead_id=lead_id,
            banco_talentos=banco_talentos,
        )
        return
    await _enviar_link_candidatura(
        instance_name, token, phone, conversa_id, fluxo,
        nome_candidato, telefone_origem, vaga_id, banco_talentos, lead_id=lead_id,
    )


async def _enviar_link_candidatura(
    instance_name: str,
    token: str,
    phone: str,
    conversa_id: str,
    fluxo: dict,
    nome_candidato: str,
    telefone_origem: str,
    vaga_id: str | None,
    banco_talentos: bool,
    lead_id: str = "",
):
    """Monta e envia o link de candidatura com nome e telefone pré-preenchidos."""
    params = {
        "nome": nome_candidato,
        "origem_tel": re.sub(r"\D", "", telefone_origem),
        "conversa_id": conversa_id,
    }
    if vaga_id:
        params["vaga_id"] = vaga_id
    if banco_talentos:
        params["banco_talentos"] = "1"
    # SQS-41 Ação 2.3: unidade escolhida pelo candidato em vagas globais
    unidade_id_link = fluxo.get("unidade_id_escolhida", "")
    if unidade_id_link:
        params["unidade_id"] = unidade_id_link
    # SQS-49 AC10: lista de cargos escolhidos em selecao_evento
    cargos_escolhidos_link = fluxo.get("cargos_escolhidos") or []
    if cargos_escolhidos_link:
        params["cargos_escolhidos"] = ",".join(cargos_escolhidos_link)

    link = _assinar_link_portal("/empregabilidade/candidatura", params)

    if banco_talentos:
        mensagem_link = (
            f"Ótimo! 📁 Acesse o link abaixo para enviar o currículo de *{nome_candidato}*:\n\n"
            f"🔗 {link}\n\n"
            "Após o envio, seu currículo será salvo no banco de talentos da rede CUCA. ✅"
        )
    else:
        mensagem_link = (
            f"Ótimo! 🎯 Acesse o link abaixo para enviar o currículo de *{nome_candidato}*:\n\n"
            f"🔗 {link}\n\n"
            "Após o envio, você receberá aqui o *número de acompanhamento* da candidatura. ✅"
        )
    await _enviar(instance_name, token, phone, mensagem_link, conversa_id=conversa_id, lead_id=lead_id)
    # S-EMP-AUD-023 passo 3: propaga a fila só quando o chamador a passou
    # explicitamente (fluxo.get retorna None pros callers antigos, que nunca
    # tinham esse campo — não adiciona ruído no fluxo deles).
    fila_pendente = fluxo.get("fila_candidaturas_pendentes")
    await _set_fluxo_async(conversa_id, {
        "perfil": "publico",
        "etapa": "aguardando_confirmacao_candidatura",
        "nome_candidato": nome_candidato,
        "link_candidatura": link,
        "vaga_id_selecionada": vaga_id,
        "banco_talentos": banco_talentos,
        # S37C-04/05: preserva histórico e atualiza prefill para o próximo ciclo
        "historico_vagas_aplicadas": fluxo.get("historico_vagas_aplicadas") or [],
        "nome_candidato_prefill": nome_candidato,
        **({"fila_candidaturas_pendentes": fila_pendente} if fila_pendente is not None else {}),
    })


# ---------------------------------------------------------------------------
# Ponto de entrada principal
# ---------------------------------------------------------------------------

_ETAPAS_EMPRESA = {
    "solicitar_cnpj", "aguardando_cnpj", "confirmando_cadastro",
    "confirmando_cadastro_com_correcao", "aguardando_criar_vaga",
    "aguardando_retorno_vaga", "consulta_empresa", "empresa_ativa",
    "menu_empresa_retomada", "menu_pos_vaga", "menu_empresa_acoes", "perguntando_unidade_vaga",
    "selecionando_vaga_edicao", "aguardando_retorno_edicao",
    "selecionando_vaga_cancelamento", "confirmando_cancelamento",
    # SQS-49: novos estados de seleção por evento
    "escolhendo_tipo_vaga", "aguardando_retorno_selecao",
}
_ETAPAS_CANDIDATO = {
    "solicitar_identificacao", "aguardando_id_candidato", "candidato_consultado",
}
_ETAPAS_PUBLICO = {
    "inicio", "listou_vagas", "candidatura_enviada",
    # Decisão do Junior (2026-08-29): "confirmando_terceiro"/"coletando_nome_terceiro" foram
    # removidas — candidatura de terceiro deixou de existir, o lead só se candidata por si.
    "coletando_nome_candidato",
    "aguardando_confirmacao_candidatura", "candidatura_confirmada",
    "pos_candidatura",            # S37C-01: novo estado para fluxo cíclico
    "oferta_banco_talentos",
    "listou_categorias",          # SQS-41: menu dinâmico por categoria
    "aguardando_escolha_unidade", # SQS-41: roteamento de vaga global
    "listando_cargos_selecao",    # SQS-49: escolha de cargo dentro de selecao_evento
    "confirmando_presenca_nome",     # SQS-56: seleção sem coleta de currículo
    "confirmando_presenca_telefone", # SQS-56: seleção sem coleta de currículo
    "coletando_nome_curriculo_publico", # SQS-58: opção 5, montar currículo pelo celular
    "listou_cargos_consolidados", # S-EMP-AUD-023 passo 2: Nível 1, cargo consolidado
    "listou_ocorrencias_cargo",   # S-EMP-AUD-023 passo 2: Nível 2, ocorrências do(s) cargo(s) escolhido(s)
    # S-EMP-FSL-03: coleta no chat (fluxo sem link) — self + vaga específica
    "coletando_data_nascimento",
    "coletando_pcd",
    "coletando_ou_confirmando_curriculo",
    # S-EMP-FSL-04: oferta de banco de talentos por corte de idade, na conversa
    "oferta_banco_idade_fsl",
    # S-EMP-FSL-06: confirmação de reaproveitamento de dados de candidatura anterior
    "confirmando_reaproveitamento_dados",
    # S-EMP-FSL-07: escolha de áreas de interesse (Banco de Talentos)
    "escolhendo_areas_interesse",
}

# S-EMP-FSL-03 (AC6): as etapas de coleta no chat expiram por inatividade como as demais
# (S-EMP-AUD-033) — uma conversa parada no meio da coleta não pode ficar presa nem contar falha
# velha na volta. Sem tratamento especial: entram no mesmo raciocínio de reset.
# S-EMP-FSL-04: `oferta_banco_idade_fsl` entra no mesmo conjunto — mesmo reset, sem tratamento
# especial (o dado coletado até ali, se descartado, não perde nada que já esteja gravado no banco).
# S-EMP-FSL-06: `confirmando_reaproveitamento_dados` idem — se expirar, a próxima tentativa self
# refaz a busca de reaproveitamento do zero (nada se perde, o dado antigo continua no banco).
# S-EMP-FSL-07: `escolhendo_areas_interesse` idem.
_ETAPAS_COLETA_CHAT_FSL = frozenset({
    "coletando_data_nascimento", "coletando_pcd", "coletando_ou_confirmando_curriculo",
    "oferta_banco_idade_fsl", "confirmando_reaproveitamento_dados", "escolhendo_areas_interesse",
})


async def processar_mensagem_empregabilidade(
    texto: str,
    phone: str,
    instance_name: str,
    token: str,
    lead_id: str,
    conversa_id: str,
    unidade_cuca: str,
    push_name: str = "Cidadão",
    midia_tipo: str = "",
    midia_url: str = "",
):
    async with _fluxo_lock_context(conversa_id):
        return await _processar_mensagem_empregabilidade_locked(
            texto,
            phone,
            instance_name,
            token,
            lead_id,
            conversa_id,
            unidade_cuca,
            push_name,
            midia_tipo,
            midia_url,
        )


async def _processar_mensagem_empregabilidade_locked(
    texto: str,
    phone: str,
    instance_name: str,
    token: str,
    lead_id: str,
    conversa_id: str,
    unidade_cuca: str,
    push_name: str = "Cidadão",
    midia_tipo: str = "",
    midia_url: str = "",
):
    """
    Entry point chamado pelo main.py quando agente_tipo = 'Empregabilidade'.
    Identifica o perfil e roteia para o fluxo correto.
    """
    fluxo = await _get_fluxo_async(conversa_id)

    # S-EMP-AUD-033 / S-ATD-02: conversa parada há mais de 24h reseta ANTES de rotear, em
    # qualquer etapa não protegida (ver `_limiar_inatividade_horas`). Só roda quando há etapa
    # salva — conversa nova ou encerrada não tem o que resetar. O estado só é regravado quando o
    # reset acontece de fato: regravar o fluxo lido apagaria marcadores que o portal grava em
    # paralelo (ex.: `vaga_criada_id`, usado pelo aviso proativo).
    etapa_salva = fluxo.get("etapa", "")
    retornou_por_inatividade = False
    if etapa_salva and _limiar_inatividade_horas(fluxo, etapa_salva) is not None:
        ultima_interacao = await _obter_ultima_interacao_anterior(conversa_id)
        if _inatividade_venceu(fluxo, etapa_salva, ultima_interacao):
            logger.info(
                "[inatividade] etapa %s expirou — conversa=%s volta ao menu", etapa_salva, conversa_id,
            )
            fluxo = _resetar_fluxo_por_inatividade(fluxo)
            await _set_fluxo_async(conversa_id, fluxo)
            retornou_por_inatividade = True

    # S-EMP-FSL-08: rede de segurança do rollback — as etapas de coleta no chat (FSL-03/04/06/07)
    # não re-checam o flag sozinhas, só o ponto de entrada (`_finalizar_candidatura_self`) checa.
    # Sem isso, desligar o botão no meio de uma coleta não teria efeito nenhum até a conversa
    # terminar ou expirar por inatividade (até 24h depois) — o "plano B" do rollout precisa ser
    # imediato, não só eventual. Reinicia no fluxo do link (mesmo formato de reset da
    # inatividade); a mensagem atual segue processada normalmente contra o novo estado — sem
    # round-trip perdido. Lê `fluxo` (não a `etapa_salva` capturada antes) porque o bloco de
    # inatividade acima já pode ter alterado — evita checar duas vezes/redundância.
    # `fail_default=True` (achado do @qa): aqui o erro tem que assumir "ainda ligado", não
    # "desligado" — diferente do ponto de entrada, aqui um erro transiente reiniciando a conversa
    # descartaria nome/data/PCD já coletados sem o admin ter desligado nada de verdade.
    if fluxo.get("etapa", "") in _ETAPAS_COLETA_CHAT_FSL and not await _fluxo_sem_link_ativo(fail_default=True):
        logger.info(
            "[fluxo-sem-link][rollback] flag desligado com conversa em etapa nova (%s) — "
            "reiniciando no fluxo do link. conversa=%s", fluxo.get("etapa", ""), conversa_id,
        )
        fluxo = {"perfil": fluxo.get("perfil"), "etapa": "inicio"}
        await _set_fluxo_async(conversa_id, fluxo)

    # SQS-41 / S-ATD-03: bypass global de "menu", em qualquer etapa. Roda logo depois do reset e do
    # rollback, antes da dúvida pendente, das palavras-chave de atendente, do convite de entrevista,
    # do aviso fora do horário e da troca de rota (AC3). A marca de dúvida (`ultima_intencao`) não é
    # tocada aqui: continua salva e dispara na mensagem seguinte. Empresa identificada recebe o
    # menu dela e nunca perde o vínculo (AC4). "menu N" abre a opção N direto (AC6).
    eh_menu, opcao_menu = _comando_menu(texto)
    if eh_menu:
        if fluxo.get("empresa_id"):
            await _set_fluxo_async(conversa_id, _fluxo_menu_empresa(fluxo))
            if opcao_menu in ("1", "2", "3", "4"):
                await _processar_empresa(
                    opcao_menu, phone, instance_name, token, lead_id, conversa_id, unidade_cuca,
                )
                return
            await _enviar(
                instance_name, token, phone, f"O que deseja fazer?\n\n{_MENU_ACOES_EMPRESA}",
                conversa_id=conversa_id, lead_id=lead_id,
            )
            return
        await _set_fluxo_async(conversa_id, _fluxo_menu_inicial(fluxo))
        if opcao_menu in ("1", "2", "3", "4", "5"):
            await _processar_menu_inicial(
                opcao_menu, phone, instance_name, token, lead_id, conversa_id, unidade_cuca,
                midia_url=midia_url,
            )
            return
        await _mostrar_menu_opcoes(instance_name, token, phone, conversa_id, lead_id)
        return

    perfil_atual = fluxo.get("perfil")
    etapa_atual = fluxo.get("etapa", "")

    # SQS-40 Task 3.3: Handover por Dúvida
    def _buscar_metadata_conversa():
        return supabase.table("conversas").select("metadata").eq("id", conversa_id).single().execute()

    cm_res = await _supabase_to_thread(_buscar_metadata_conversa)
    cm_meta = (cm_res.data or {}).get("metadata") or {}
    
    if cm_meta.get("ultima_intencao") == "duvida":
        cm_meta["ultima_intencao"] = None
        logger.info(f"[SQS-40] Disparando transbordo por dúvida — lead {phone[:6]}****")
        await _acionar_transbordo_empregabilidade(
            conversa_id=conversa_id,
            unidade_cuca=unidade_cuca,
            instance_name=instance_name,
            token=token,
            phone=phone,
            lead_id=lead_id,
            motivo="duvida",
            mensagem_sucesso="Sua solicitação foi registrada. Em breve você será atendido por nossa equipe.",
            metadata_update=cm_meta,
        )
        return

    # Detecção por expressão natural: usuário pede explicitamente atendimento humano
    _texto_lower = texto.strip().lower()
    _CONTAINS_HANDOVER = {
        "falar com humano", "falar com um humano", "atendente humano", "falar com atendente",
        "falar com o atendente", "falar com um atendente", "falar com a atendente",
        "quero atendente", "quero humano", "humano por favor", "pessoa real",
        "quero falar com atendente", "quero falar com o atendente",
        "preciso de atendente", "chamar atendente", "atendente por favor",
        "falar com pessoa", "atendimento humano", "preciso de ajuda humana",
        "falar com alguem", "falar com alguém", "falar com um alguem", "falar com um alguém",
        "quero falar com alguem", "quero falar com alguém", "quero falar com um humano",
        "me passa para humano", "me passa para atendente", "falar com uma pessoa",
        "quero atendimento", "preciso de atendimento", "falar com suporte",
    }
    if any(kw in _texto_lower for kw in _CONTAINS_HANDOVER):
        logger.info(f"[HANDOVER-KW] Transbordo por palavra-chave — lead {phone[:6]}****")
        await _acionar_transbordo_empregabilidade(
            conversa_id=conversa_id,
            unidade_cuca=unidade_cuca,
            instance_name=instance_name,
            token=token,
            phone=phone,
            lead_id=lead_id,
            motivo="palavra_chave",
            mensagem_sucesso="Sua solicitação foi registrada. Em breve você será atendido por nossa equipe.",
        )
        return

    # S-ATD-02 (AC6 a AC8): primeira mensagem depois do reset por inatividade. Fica depois dos
    # pedidos de atendente (dúvida pendente e palavra-chave), para quem volta pedindo uma pessoa
    # ser transferido, e antes do convite de entrevista, que apagaria o vínculo da empresa. Quem
    # volta digitando "menu" já foi atendido pelo bypass acima (S-ATD-03), que preserva o vínculo.
    # A mensagem nunca recebe a pergunta da etapa antiga.
    if retornou_por_inatividade:
        if fluxo.get("empresa_id"):
            empresa_nome = fluxo.get("empresa_nome_exibicao") or fluxo.get("empresa_nome") or ""
            saudacao_empresa = (
                f"Que bom ter você de volta, *{empresa_nome}*! 👋" if empresa_nome
                else "Que bom ter você de volta! 👋"
            )
            await _enviar(
                instance_name, token, phone,
                f"{saudacao_empresa}\n\nO que deseja fazer?\n\n{_MENU_ACOES_EMPRESA}",
                conversa_id=conversa_id, lead_id=lead_id,
            )
            return
        if _eh_saudacao(texto):
            # Mesma abertura do menu na 1ª interação (`_rotear_por_intencao`, ramo ambíguo).
            await _mostrar_menu_opcoes(
                instance_name, token, phone, conversa_id, lead_id,
                "Olá! Para eu te ajudar melhor, escolha uma das opções:",
            )
            return
        # Qualquer outro texto segue para o roteamento normal: com `menu_inicial` e sem `perfil`,
        # cai em `_processar_menu_inicial` (atalho de número, palavra-chave e classificador).

    # SQS-40 Task 3.4: Interceptar respostas ao convite de entrevista
    texto_norm = texto.strip()
    # candidaturas.telefone é salvo sem o código de país (55); phone do JID tem "55" prefixado
    phone_local = phone[2:] if phone.startswith("55") and len(phone) > 11 else phone
    def _buscar_convites_entrevista():
        return (
            supabase.table("candidaturas")
            .select("id, nome")
            .eq("telefone", phone_local)
            .eq("status", "convite_enviado")
            .execute().data or []
        )

    cands_convite = await _supabase_to_thread(_buscar_convites_entrevista)

    if cands_convite:
        cand = cands_convite[0]
        cand_id = cand["id"]
        cand_nome = cand.get("nome", "Candidato")

        if texto_norm in ("1", "1.", "sim", "sim!", "confirmar", "confirmado"):
            def _confirmar_entrevista():
                supabase.table("candidaturas").update({"status": "entrevista_confirmada"}).eq("id", cand_id).execute()

            await _supabase_to_thread(_confirmar_entrevista)
            await _set_fluxo_async(conversa_id, {"perfil": "encerrado"})
            await _enviar(
                instance_name, token, phone,
                f"✅ Recebemos sua confirmação, *{cand_nome}*! Sua presença na entrevista foi registrada com sucesso. "
                f"Boa sorte! Em caso de dúvidas, pode chamar aqui. 🍀",
                conversa_id=conversa_id, lead_id=lead_id
            )
            return
        elif texto_norm in ("2", "2.", "não", "nao", "não posso", "nao posso", "recusar"):
            def _recusar_entrevista():
                supabase.table("candidaturas").update({"status": "entrevista_recusada"}).eq("id", cand_id).execute()

            await _supabase_to_thread(_recusar_entrevista)
            await _set_fluxo_async(conversa_id, {"perfil": "encerrado"})
            await _enviar(
                instance_name, token, phone,
                f"Entendido, *{cand_nome}*. Recebemos sua resposta e registramos que você não poderá comparecer desta vez. "
                f"Continue acompanhando novas oportunidades pelo CUCA! 💙",
                conversa_id=conversa_id, lead_id=lead_id
            )
            return
        elif texto_norm in ("3", "3.", "dúvida", "duvida", "?"):
            # Marcar dúvida e deixar o fluxo normal de transbordo tratar
            def _marcar_duvida_convite():
                cm_res2 = supabase.table("conversas").select("metadata").eq("id", conversa_id).single().execute()
                cm_meta2 = (cm_res2.data or {}).get("metadata") or {}
                cm_meta2["ultima_intencao"] = "duvida"
                supabase.table("conversas").update({"metadata": cm_meta2}).eq("id", conversa_id).execute()

            await _supabase_to_thread(_marcar_duvida_convite)
            # Reprocessar com a flag de dúvida agora setada (vai cair no bloco acima)
            await processar_mensagem_empregabilidade(
                texto, phone, instance_name, token, lead_id, conversa_id, unidade_cuca, push_name
            )
            return
        else:
            # Resposta não reconhecida — re-exibir opções
            await _enviar(
                instance_name, token, phone,
                f"Olá, *{cand_nome}*! 👋 Você possui um convite de entrevista pendente. Por favor, responda:\n\n"
                f"*1* - ✅ Confirmar presença\n"
                f"*2* - ❌ Não poderei comparecer\n"
                f"*3* - ❓ Tenho uma dúvida",
                conversa_id=conversa_id, lead_id=lead_id
            )
            return

    # S-EMP-AUD-040: aviso de fora-do-horário pendente (ver `_acionar_transbordo_empregabilidade`).
    # Checado antes do roteamento por perfil/etapa pelo mesmo motivo de `confirmando_troca_rota`
    # logo abaixo — essa etapa não pertence a nenhum perfil, é um estado transitório que pode ter
    # sido alcançado a partir de empresa, candidato ou público.
    if etapa_atual == "fora_horario_aguardando_assunto":
        contexto_fora_horario = fluxo.get("_fora_horario_contexto") or {}
        fluxo_anterior_fora_horario = contexto_fora_horario.get("fluxo_anterior") or {}
        if _quer_encerrar_fora_horario(texto):
            await _encerrar_fluxo(
                conversa_id, instance_name, token, phone, fluxo.get("perfil") or "publico",
                mensagem_customizada=_MSG_FORA_HORARIO_ENCERRAMENTO,
            )
            return
        # Outro assunto — restaura o estado anterior à mensagem de horário e reprocessa a MESMA
        # mensagem contra ele, sem perdê-la (AC5). `processar_mensagem_empregabilidade` (não a
        # variante `_locked`) porque o lock é reentrante por conversa_id (_fluxo_lock_context),
        # mesmo padrão já usado no reprocesso de dúvida do convite de entrevista, acima.
        await _set_fluxo_async(conversa_id, fluxo_anterior_fora_horario)
        await processar_mensagem_empregabilidade(
            texto, phone, instance_name, token, lead_id, conversa_id, unidade_cuca, push_name,
            midia_tipo, midia_url,
        )
        return

    # S-WM-20 Task 5 (ajuste 3): resposta de confirmação de troca de rota
    # pendente (ver _perguntar_confirmacao_troca_rota). Checado antes do
    # roteamento por perfil/etapa porque essa etapa não pertence a nenhum
    # perfil — é um estado transitório entre fluxos.
    if etapa_atual == "confirmando_troca_rota":
        t_conf_rota = texto.strip().lower()
        sem_pendente = fluxo.get("_troca_rota_pendente") or {}
        unidade_pendente = fluxo.get("_troca_rota_unidade_cuca", "")
        if t_conf_rota in _AFIRMATIVO_ROTA:
            from intencao_detector import extrair_setor_da_mensagem  # noqa: PLC0415
            await _rotear_por_intencao(
                sem_pendente, texto, phone, instance_name, token, lead_id, conversa_id,
                unidade_pendente, extrair_setor_da_mensagem, midia_url=midia_url,
            )
            return
        # Não confirmou (ou resposta que não seja um "sim" claro) — não travar
        # aqui: volta pro menu geral em vez de insistir na mesma pergunta. S-ATD-03 (AC7): a
        # conversa fica esperando a opção do menu (antes gravava `{}` e o número respondido ia
        # para o detector de intenção como se fosse a 1ª mensagem).
        await _mostrar_menu_opcoes(instance_name, token, phone, conversa_id, lead_id)
        await _set_fluxo_async(conversa_id, _fluxo_menu_inicial(fluxo))
        return

    # Rotear pelo perfil salvo OU pela etapa (evita loop quando _set_fluxo não preservou perfil)
    if perfil_atual == "empresa" or etapa_atual in _ETAPAS_EMPRESA:
        await _processar_empresa(texto, phone, instance_name, token, lead_id, conversa_id, unidade_cuca)
        return
    if perfil_atual == "candidato" or etapa_atual in _ETAPAS_CANDIDATO:
        await _processar_candidato(texto, phone, instance_name, token, lead_id, conversa_id)
        return
    if perfil_atual == "publico" or etapa_atual in _ETAPAS_PUBLICO:
        await _processar_publico(texto, phone, instance_name, token, lead_id, conversa_id, unidade_cuca, midia_url=midia_url)
        return

    # Retomada de empresa sem etapa ativa mas com empresa_id salvo
    empresa_id_salvo = fluxo.get("empresa_id")
    if empresa_id_salvo:
        await _processar_empresa(texto, phone, instance_name, token, lead_id, conversa_id, unidade_cuca)
        return

    # Usuário respondeu ao menu inicial com número ou palavra-chave
    if etapa_atual == "menu_inicial":
        await _processar_menu_inicial(texto, phone, instance_name, token, lead_id, conversa_id, unidade_cuca, midia_url=midia_url)
        return

    # SQS-49: detectar resposta de confirmação de presença (SIM/NÃO) para selecao_evento
    # Só intercepta quando fluxo está vazio e resposta é exatamente SIM ou NÃO/NAO.
    # Risco de falso positivo é mínimo pois exige candidatura selecionada com cargo_escolhido.
    t_conf = texto.strip().lower()
    if not fluxo and t_conf in _RESPOSTAS_ENTREVISTA_BINARIA and _confirmacao_presenca_selecao_ativa():
        tel_limpo = re.sub(r"\D", "", phone)
        if tel_limpo.startswith("55") and len(tel_limpo) > 11:
            tel_limpo = tel_limpo[2:]
        def _buscar_candidatura_evento():
            return supabase.table("candidaturas").select(
                "id, cargo_escolhido, confirmacao_presenca"
            ).eq("telefone", tel_limpo).eq("status", "selecionado").not_.is_(
                "cargo_escolhido", "null"
            ).is_("confirmacao_presenca", "null").order("updated_at", desc=True).limit(1).execute()

        cand_event = await _supabase_to_thread(_buscar_candidatura_evento)
        if cand_event.data:
            cand = cand_event.data[0]
            confirmacao = "confirmado" if t_conf in _CONFIRMA_ENTREVISTA else "recusado"
            def _atualizar_confirmacao_presenca():
                supabase.table("candidaturas").update({
                    "confirmacao_presenca": confirmacao
                }).eq("id", cand["id"]).execute()

            await _supabase_to_thread(_atualizar_confirmacao_presenca)
            cargo = cand.get("cargo_escolhido", "")
            if confirmacao == "confirmado":
                await _enviar(
                    instance_name, token, phone,
                    f"✅ *Presença confirmada!*\n\n"
                    f"Sua participação no processo seletivo{' para ' + cargo if cargo else ''} está registrada.\n\n"
                    "Fique atento ao dia e horário informados. Boa sorte! 💪\n\n"
                    "_Qualquer dúvida, entre em contato com a unidade CUCA._",
                    conversa_id=conversa_id, lead_id=lead_id
                )
            else:
                await _enviar(
                    instance_name, token, phone,
                    f"❌ *Ausência registrada.*\n\n"
                    "Tudo bem! Seu registro foi atualizado. Se mudar de ideia ou quiser ver outras oportunidades, é só nos chamar. 🤝",
                    conversa_id=conversa_id, lead_id=lead_id
                )
            logger.info(f"[SQS-49] Confirmação de presença '{confirmacao}' registrada para candidatura {cand['id']}")
            return

    # S-EMP-01-01 / S-WM-20 Task 3: Detector de intenção — primeira interação ou perfil indefinido
    from intencao_detector import avaliar_mensagem_contextual, extrair_nome_heuristico, extrair_setor_da_mensagem  # noqa: PLC0415
    def _buscar_lead_nome():
        return supabase.table("leads").select("nome").eq("id", lead_id).maybe_single().execute()

    lead_res = await _supabase_to_thread(_buscar_lead_nome)
    lead_nome = (lead_res.data or {}).get("nome") or extrair_nome_heuristico(texto)
    intencao_res = await avaliar_mensagem_contextual(
        texto, midia_tipo, perfil=None, etapa=None,
        ultima_msg_bot=await _ultima_mensagem_bot_async(conversa_id), lead_nome=lead_nome,
    )
    await _log_intencao_async(conversa_id, intencao_res["intencao"])
    await _rotear_por_intencao(
        intencao_res, texto, phone, instance_name, token, lead_id, conversa_id, unidade_cuca,
        extrair_setor_da_mensagem, midia_url=midia_url,
    )


# ---------------------------------------------------------------------------
# S-EMP-01-01 — Helpers de intenção
# ---------------------------------------------------------------------------

async def _processar_menu_inicial(
    texto: str,
    phone: str,
    instance_name: str,
    token: str,
    lead_id: str,
    conversa_id: str,
    unidade_cuca: str,
    midia_url: str = "",
) -> None:
    """Dispatch da etapa `menu_inicial` (extraído de
    `processar_mensagem_empregabilidade` para ser testável isoladamente,
    mesmo padrão de `_processar_empresa`/`_processar_candidato`/
    `_processar_publico`). Dígito/palavra-chave exata primeiro (rápido, sem
    LLM); só na falha do parser chama o classificador semântico — S-WM-20
    Task 5 (ajuste 1): antes desse ajuste, qualquer frase que não batesse
    exatamente reexibia este mesmo menu para sempre (achado do Junior em
    staging: '3' também não escapava, porque o atalho de dígito em
    `avaliar_mensagem_contextual` só evita a chamada ao LLM, não interpreta o
    dígito — quem interpretava era só este dispatch)."""
    t = texto.strip().lower()
    if t in ("1", "empresa", "divulgar", "divulgar vaga", "quero divulgar",
             "marcar selecao", "marcar seleção", "selecao", "seleção"):
        await _set_fluxo_async(conversa_id, {"perfil": "empresa", "etapa": "solicitar_cnpj"})
        await _processar_empresa(texto, phone, instance_name, token, lead_id, conversa_id, unidade_cuca)
        return
    if t in ("2", "candidato", "candidatura", "minha candidatura", "acompanhar"):
        await _set_fluxo_async(conversa_id, {"perfil": "candidato", "etapa": "solicitar_identificacao"})
        await _processar_candidato(texto, phone, instance_name, token, lead_id, conversa_id)
        return
    if t in ("3", "vagas", "vaga", "ver vagas", "vagas abertas", "quero trabalhar", "emprego"):
        # S-ATD-03: mantém `historico_vagas_aplicadas`/`nome_candidato_prefill` que o menu
        # preservou (ex.: "voltar" até o menu). Antes do AC7, esse caminho ia direto para a etapa
        # `inicio` com os campos; sem isso, a listagem voltaria a oferecer vaga já aplicada na sessão.
        fluxo_menu = await _get_fluxo_async(conversa_id)
        novo_fluxo = {"perfil": "publico", "etapa": "inicio"}
        for campo in _CAMPOS_PRESERVADOS_RESET_PUBLICO:
            if (fluxo_menu or {}).get(campo):
                novo_fluxo[campo] = fluxo_menu[campo]
        await _set_fluxo_async(conversa_id, novo_fluxo)
        await _processar_publico(texto, phone, instance_name, token, lead_id, conversa_id, unidade_cuca, midia_url=midia_url)
        return
    if t in ("4", "enviar curriculo", "enviar currículo", "deixar curriculo", "deixar currículo",
             "sem vaga", "curriculo sem vaga", "currículo sem vaga", "banco", "cadastrar curriculo",
             "cadastrar currículo"):
        await _set_fluxo_async(conversa_id, {
            "perfil": "publico",
            "etapa": "coletando_nome_candidato",
            "banco_talentos": True,
        })
        await _enviar(
            instance_name, token, phone,
            "📁 *Enviar Currículo (sem vaga)*\n\n"
            "Vamos cadastrar seu currículo no banco de talentos da rede CUCA. "
            "Quando surgir uma oportunidade compatível com seu perfil, a equipe entrará em contato.\n\n"
            "Para começar, preciso do seu *nome completo*:",
            conversa_id=conversa_id, lead_id=lead_id,
        )
        return
    # SQS-58: opção 5 — candidato sem currículo pronto monta o próprio pelo
    # celular (link público, formulário estruturado, PDF automático). Rota
    # separada da opção 4 (upload de arquivo pronto + triagem da IA antes de
    # entrar no banco) — não reaproveita a mesma etapa/mensagem.
    if t in ("5", "criar meu curriculo agora", "criar meu currículo agora",
             "criar curriculo", "criar currículo", "criar curriculo agora",
             "criar currículo agora", "montar curriculo", "montar currículo",
             "não tenho curriculo", "nao tenho curriculo", "não tenho currículo",
             "nao tenho currículo"):
        await _set_fluxo_async(conversa_id, {
            "perfil": "publico",
            "etapa": "coletando_nome_curriculo_publico",
        })
        await _enviar(
            instance_name, token, phone,
            "📝 *Criar meu Currículo agora*\n\n"
            "Vamos montar seu currículo pelo celular: você preenche um formulário rápido, "
            "recebe o PDF pronto e ele já entra no banco de talentos da rede CUCA.\n\n"
            "Para começar, preciso do seu *nome completo*:",
            conversa_id=conversa_id, lead_id=lead_id,
        )
        return
    # S-WM-20 Task 5 (ajuste 1): nenhum dígito/palavra-chave exata bateu —
    # antes disso encerrava numa correspondência EXATA sem nunca chamar o
    # classificador. Parser falhou → tenta o classificador semântico antes de
    # repetir o erro, mesmo padrão híbrido usado no resto do arquivo.
    from intencao_detector import avaliar_mensagem_contextual, extrair_setor_da_mensagem  # noqa: PLC0415
    sem_menu = await avaliar_mensagem_contextual(
        texto, perfil=None, etapa="menu_inicial", ultima_msg_bot=await _ultima_mensagem_bot_async(conversa_id),
    )
    # S-EMP-AUD-043: mesma guarda — pergunta sobre o assunto na primeira mensagem não é
    # despedida (3º dos pontos de consumo de `quer_sair` mapeados pela story).
    if sem_menu["quer_sair"] and not _pergunta_generica_nao_e_saida(texto):
        await _encerrar_fluxo(conversa_id, instance_name, token, phone, "publico")
        return
    await _rotear_por_intencao(
        sem_menu, texto, phone, instance_name, token, lead_id, conversa_id, unidade_cuca,
        extrair_setor_da_mensagem, midia_url=midia_url,
    )


def _log_intencao(conversa_id: str, intencao: str) -> None:
    """Grava intencao_detectada em conversas.metadata para rastreabilidade (AC#7)."""
    try:
        res = supabase.table("conversas").select("metadata").eq("id", conversa_id).single().execute()
        metadata = (res.data or {}).get("metadata") or {}
        metadata["intencao_detectada"] = intencao
        supabase.table("conversas").update({"metadata": metadata}).eq("id", conversa_id).execute()
    except Exception as exc:
        logger.warning("[intencao] Falha ao gravar intencao_detectada: %s", exc)


_LOG_INTENCAO_SYNC = _log_intencao


# ---------------------------------------------------------------------------
# S-EMP-AUD-041 — Redirecionamento Emprega+ → Institucional (Cuca Atende+)
# ---------------------------------------------------------------------------

# Lista FECHADA e estreita — só nomes de atividade que nunca nomeiam um cargo real no CUCA
# (decisão consciente, Item B da story: termos ambíguos como "curso"/"turma"/"academia" ficam
# DE FORA de propósito, porque também aparecem em pedidos legítimos de emprego — uma lista
# larga misdirecionaria candidato a emprego, o que é pior que o bug original). Sem marcadores
# de ocupação (professor/instrutor/oficineiro): confirmado com o Junior em 05/09/2026 que a
# Rede CUCA não divulga vaga dessas modalidades neste canal — se isso mudar, esta lista precisa
# ser revista (ver Change Log da story).
_MODALIDADES_INSTITUCIONAL = (
    "boxe", "judô", "judo", "capoeira", "natação", "natacao", "muay thai",
    "jiu-jitsu", "ballet", "vôlei", "volei", "futsal", "skate", "grafite", "zumba",
)
_MODALIDADES_INSTITUCIONAL_REGEX = re.compile(
    r"(?<!\w)(?:" + "|".join(re.escape(t) for t in _MODALIDADES_INSTITUCIONAL) + r")(?!\w)",
    re.IGNORECASE,
)


def _assunto_institucional(texto: str) -> bool:
    """Pré-filtro determinístico (NÃO é keyword de intenção — roda depois do LLM já ter
    classificado `candidato_vaga`) pra pegar o caso em que o lead pergunta de turma/atividade
    do Institucional (ex.: "quando abre a vaga de boxe?") e seria misdirecionado pra oferta de
    Banco de Talentos pelo branch `cargo_mencionado` (S-EMP-AUD-030). Match por palavra
    inteira — mesmo princípio do `contemPalavra` do motor-agente — pra não casar substring
    dentro de outra palavra."""
    return bool(_MODALIDADES_INSTITUCIONAL_REGEX.search(texto))


_TTL_CACHE_NUMERO_INSTITUCIONAL_SEGUNDOS = 300
_CACHE_NUMERO_INSTITUCIONAL: dict[str, tuple[float, str | None]] = {}


async def _buscar_numero_institucional() -> str | None:
    """Lê o número do Cuca Atende+ (canal `institucional`) em
    `configuracoes.numeros_canais_cuca`, com cache em processo de TTL curto (evita 1 SELECT
    por mensagem redirecionada — custo em escala citado na story). Nunca propaga exceção:
    linha ausente, JSON malformado ou erro de rede caem em `None`, que
    `_montar_mensagem_institucional` já trata sem número — mesmo contrato defensivo de
    `buscarNumeroCanal` no motor-agente (Deno)."""
    cache_hit = _CACHE_NUMERO_INSTITUCIONAL.get("numero")
    if cache_hit and (time.time() - cache_hit[0]) < _TTL_CACHE_NUMERO_INSTITUCIONAL_SEGUNDOS:
        return cache_hit[1]

    def _consultar():
        return (
            supabase.table("configuracoes").select("valor")
            .eq("chave", "numeros_canais_cuca").maybe_single().execute()
        )

    numero: str | None = None
    try:
        res = await _supabase_to_thread(_consultar)
        numeros = (res.data or {}).get("valor") or {}
        candidato = numeros.get("institucional")
        numero = candidato if isinstance(candidato, str) and candidato.strip() else None
    except Exception as exc:
        logger.warning("[S-EMP-AUD-041] falha ao buscar número institucional, fallback sem número: %s", exc)
        numero = None

    _CACHE_NUMERO_INSTITUCIONAL["numero"] = (time.time(), numero)
    return numero


_MSG_INSTITUCIONAL_COM_NUMERO = (
    "Essa turma/atividade é da Rede CUCA, não uma vaga de emprego — quem cuida disso é o time "
    "do *Cuca Atende+*! 😊 Chama eles direto no wa.me/{numero} que te passam os detalhes "
    "certinho.\n\n"
    "Se quiser, posso te ajudar a ver as vagas de emprego disponíveis por aqui. É só me chamar!"
)
_MSG_INSTITUCIONAL_SEM_NUMERO = (
    "Essa turma/atividade é da Rede CUCA, não uma vaga de emprego — quem cuida disso é o time "
    "do *Cuca Atende+*! 😊 Em breve te passo o contato certinho aqui.\n\n"
    "Se quiser, posso te ajudar a ver as vagas de emprego disponíveis por aqui. É só me chamar!"
)


def _montar_mensagem_institucional(numero: str | None) -> str:
    """Monta a mensagem de redirecionamento só a partir de código + config — NUNCA do texto do
    LLM (mesma garantia de `montarMensagemEncaminhamento`, motor-agente). Sanitiza `numero` pra
    só dígitos antes de montar o link wa.me; se sobrar vazio depois de sanitizar (config
    ausente, malformada ou só máscara sem dígito), cai no texto sem link — nunca gera
    "wa.me/None" nem link quebrado (AC5)."""
    numero_limpo = re.sub(r"\D", "", numero) if numero else ""
    if not numero_limpo:
        return _MSG_INSTITUCIONAL_SEM_NUMERO
    return _MSG_INSTITUCIONAL_COM_NUMERO.format(numero=numero_limpo)


async def _rotear_por_intencao(
    intencao_res: dict,
    texto: str,
    phone: str,
    instance_name: str,
    token: str,
    lead_id: str,
    conversa_id: str,
    unidade_cuca: str,
    extrair_setor_fn=None,
    midia_url: str = "",
) -> None:
    """Roteia a primeira mensagem com base na intenção detectada (S-EMP-01-01)."""
    intencao = intencao_res.get("intencao", "ambiguo")
    nome = intencao_res.get("nome") or ""
    saudacao_nome = f" {nome}!" if nome else "!"

    async def e(msg: str) -> None:
        await _enviar(instance_name, token, phone, msg, conversa_id=conversa_id, lead_id=lead_id)

    logger.info("[intencao] %s → %s", phone[:6] + "****", intencao)

    # S-EMP-AUD-041 (hotfix 2026-09-06): achado de produção — "Quero saber sobre futsal" (sem
    # menção a "vaga"/emprego) foi classificado pelo LLM como intencao="ambiguo", não
    # "candidato_vaga", e caía direto no menu genérico de "não entendi" — o filtro original só
    # rodava dentro do branch `candidato_vaga` (funcionava pra "quando abre a VAGA de boxe?",
    # que tem a palavra "vaga" e empurra o classificador nessa direção, mas não pra uma pergunta
    # pura sobre a modalidade, sem framing de emprego, que é o caso mais comum na prática).
    # Movido pra rodar ANTES do dispatch por intenção, cobrindo `ambiguo` também — mas restrito a
    # `candidato_vaga`/`ambiguo`, não a TODAS as intenções: uma empresa dizendo "quero divulgar
    # vaga de instrutor de zumba" tem intencao="empresa" e não pode ser desviada pro
    # Institucional só porque a frase contém um termo da lista fechada.
    if intencao in ("candidato_vaga", "ambiguo") and _assunto_institucional(texto):
        numero_institucional = await _buscar_numero_institucional()
        await e(_montar_mensagem_institucional(numero_institucional))
        return

    if intencao == "empresa":
        # 2026-09 (achado de auditoria de conversas reais, 01/09): antes sempre pedia
        # CNPJ do zero, mesmo quando a empresa já tinha sido confirmada minutos antes na
        # mesma conversa (caminho: usuário diz "não" a um menu, depois reafirma intenção
        # por texto livre — reentra aqui via `confirmando_troca_rota`, sem passar pelo
        # check de `empresa_id_salvo` que já existe no despacho normal, `:5560-5561`).
        # Reaproveita a branch de retomada que `_processar_empresa` já tem (`:1953`) em
        # vez de duplicar a lógica aqui.
        fluxo_atual = await _get_fluxo_async(conversa_id)
        if fluxo_atual.get("empresa_id"):
            await _set_fluxo_async(conversa_id, {**fluxo_atual, "perfil": "empresa", "etapa": ""})
            await _processar_empresa(texto, phone, instance_name, token, lead_id, conversa_id, unidade_cuca)
            return
        # AC#5 — pede CNPJ diretamente, humanizado
        await e(f"Olá{saudacao_nome} Me passa o CNPJ da empresa (somente números) para verificar seu cadastro:")
        await _set_fluxo_async(conversa_id, {"perfil": "empresa", "etapa": "aguardando_cnpj"})

    elif intencao == "candidato_vaga":
        # AC#1 — lista até 5 vagas abertas (com filtro de setor quando mencionado)
        setor_kw, setor_canonical = extrair_setor_fn(texto) if extrair_setor_fn else (None, None)
        # S-EMP-AUD-030: cargo/profissão específica ("tem vaga de enfermeira?") é
        # texto livre, mecanismo separado e complementar ao filtro de setor
        # (categoria fechada, ~15 opções do portal) — checado antes do setor,
        # já que é mais específico quando presente.
        cargo_mencionado = (intencao_res.get("cargo_mencionado") or "").strip()
        # S-EMP-AUD-041: o filtro de `_assunto_institucional` já rodou no topo desta função,
        # antes do dispatch por intenção (cobre `candidato_vaga` e `ambiguo`) — não duplicado
        # aqui.

        if cargo_mencionado:
            # busca todas as vagas abertas e filtra em Python por titulo OU
            # cargos_lista (substring case-insensitive, mesmo padrão do setor)
            # — titulo sozinho não cobre a maioria dos cargos reais hoje.
            def _buscar_vagas_cargo():
                return (
                    supabase.table("vagas").select("id, titulo, descricao, cargos_lista")
                    .eq("status", "aberta").order("created_at", desc=True).limit(50).execute().data or []
                )

            vagas_pool = await _supabase_to_thread(_buscar_vagas_cargo)
            termo_cargo = cargo_mencionado.lower()

            def _vaga_bate_cargo(v: dict) -> bool:
                if termo_cargo in (v.get("titulo") or "").lower():
                    return True
                return any(
                    termo_cargo in str(item.get("titulo") or "").lower()
                    for item in (v.get("cargos_lista") or [])
                    if isinstance(item, dict)
                )

            vagas = [v for v in vagas_pool if _vaga_bate_cargo(v)][:5]

            if not vagas:
                await e(
                    f"No momento não há vagas para *{cargo_mencionado}*. 😕\n\n"
                    "Você se interessa em deixar seu currículo no nosso Banco de Talentos?"
                )
                await _set_fluxo_async(conversa_id, {"perfil": "publico", "etapa": "oferta_banco_talentos"})
                return

            mapa_vagas_cargo: dict[str, str] = {}
            linhas_cargo = [f"Olá{saudacao_nome} Encontrei vagas de *{cargo_mencionado}* — digite o número:\n"]
            for i, v in enumerate(vagas, start=1):
                descricao_curta = (v.get("descricao") or "")[:60].rstrip()
                sufixo = "..." if len(v.get("descricao") or "") > 60 else ""
                linhas_cargo.append(
                    f"*{i}* - {v['titulo']}" + (f": {descricao_curta}{sufixo}" if descricao_curta else "")
                )
                mapa_vagas_cargo[str(i)] = v["id"]
            linhas_cargo.append("\nDigite o *número da vaga* para se candidatar.")
            await e("\n".join(linhas_cargo))
            await _set_fluxo_async(conversa_id, {
                "perfil": "publico",
                "etapa": "listou_vagas",
                "mapa_vagas": mapa_vagas_cargo,
                "ultima_vaga_id": vagas[-1]["id"] if vagas else None,
            })
            return

        if setor_canonical:
            # busca mais vagas para filtrar por setor em Python (substring match)
            def _buscar_vagas_setor():
                return (
                    supabase.table("vagas").select("id, titulo, descricao, setor")
                    .eq("status", "aberta").order("created_at", desc=True).limit(50).execute().data or []
                )

            vagas_pool = await _supabase_to_thread(_buscar_vagas_setor)
            vagas = [
                v for v in vagas_pool
                if any(setor_canonical.lower() in (s or "").lower() for s in (v.get("setor") or []))
            ][:5]
        else:
            def _buscar_vagas_recentes():
                return (
                    supabase.table("vagas").select("id, titulo, descricao")
                    .eq("status", "aberta").order("created_at", desc=True).limit(5).execute().data or []
                )

            vagas = await _supabase_to_thread(_buscar_vagas_recentes)

        if not vagas:
            if setor_canonical:
                await e(
                    f"Não temos vagas de *{setor_kw}* no momento. 😕\n\n"
                    "Deseja ver outras vagas disponíveis?"
                )
                await _set_fluxo_async(conversa_id, {"perfil": "publico", "etapa": "inicio"})
            else:
                await e(
                    f"Olá{saudacao_nome} No momento não há vagas abertas. 😕\n\n"
                    "Posso cadastrar seu currículo no banco de talentos para quando surgir uma oportunidade.\n\n"
                    "Deseja? Responda *sim* ou *não*."
                )
                await _set_fluxo_async(conversa_id, {"perfil": "publico", "etapa": "oferta_banco_talentos"})
            return

        mapa_vagas: dict[str, str] = {}
        prefixo = f"de *{setor_kw}* " if setor_kw else ""
        linhas = [f"Olá{saudacao_nome} Segue as vagas {prefixo}abertas hoje — digite o número:\n"]
        for i, v in enumerate(vagas, start=1):
            descricao_curta = (v.get("descricao") or "")[:60].rstrip()
            sufixo = "..." if len(v.get("descricao") or "") > 60 else ""
            linhas.append(f"*{i}* - {v['titulo']}" + (f": {descricao_curta}{sufixo}" if descricao_curta else ""))
            mapa_vagas[str(i)] = v["id"]

        linhas.append("\nDigite o *número da vaga* para se candidatar.")
        await e("\n".join(linhas))
        await _set_fluxo_async(conversa_id, {
            "perfil": "publico",
            "etapa": "listou_vagas",
            "mapa_vagas": mapa_vagas,
            "ultima_vaga_id": vagas[-1]["id"] if vagas else None,
        })

    elif intencao == "banco_talentos":
        # Correção: perguntar contexto (vaga específica ou banco) antes de ir direto ao nome
        await e(
            f"Olá{saudacao_nome} Você quer se candidatar a uma *vaga específica* "
            "ou deixar seu currículo no *Banco de Talentos*?\n\n"
            "Responda *vaga* ou *banco de talentos*."
        )
        await _set_fluxo_async(conversa_id, {"perfil": "publico", "etapa": "inicio"})

    elif intencao == "upload":
        # AC#3 — pergunta contexto antes de processar o arquivo
        await e(
            f"Olá{saudacao_nome} antes de subir seu currículo: você quer se candidatar a uma "
            "*vaga específica* ou deixar no *Banco de Talentos*?\n\n"
            "Responda *vaga* ou *banco de talentos*."
        )
        # S-EMP-FSL-02: guarda a URL real do anexo (capturada pela S-WM-68 e agora trafegada até
        # aqui) em vez do booleano morto `arquivo_pendente`, que era escrito e nunca lido. Fica
        # INERTE até a FSL-03 consumi-la sob o flag do fluxo sem link — com o botão desligado,
        # ninguém lê `arquivo_pendente_url`, então o comportamento é idêntico ao de hoje. Se o lead
        # reenviar um arquivo antes da hora, a URL mais recente sobrescreve a anterior (pode ter
        # corrigido o arquivo). `midia_url` vazio (ex.: chegou só o tipo, sem URL) também é guardado
        # como "" — inofensivo.
        novo_fluxo = {"perfil": "publico", "etapa": "inicio"}
        if midia_url:
            novo_fluxo["arquivo_pendente_url"] = midia_url
        await _set_fluxo_async(conversa_id, novo_fluxo)

    else:
        # AC#4 / bug 1 (S-WM-20 Task 3): ambíguo — menu determinístico em vez
        # de pergunta aberta. O LLM sem contexto (primeira mensagem) não é
        # confiável o bastante para decidir sozinho; o menu numérico dá uma
        # opção clara.
        #
        # S-WM-20 Task 5 (ajuste 1 e 4): a etapa "menu_inicial" agora tem
        # fallback com classificador semântico (não trava mais em texto livre
        # — ver processar_mensagem_empregabilidade), então voltou a ser seguro
        # setá-la aqui, restaurando o atalho de dígito puro (1-4) que ficou
        # órfão quando essa linha foi removida na correção da regressão
        # crítica. Também diferencia a 1ª interação real (nenhuma mensagem do
        # bot ainda existe nesta conversa) de uma ambiguidade repetida — "Não
        # entendi" não faz sentido quando é a primeira coisa que o lead
        # escreveu.
        eh_primeira_interacao = await _ultima_mensagem_bot_async(conversa_id) is None
        intro = (
            f"Olá{saudacao_nome} Para eu te ajudar melhor, escolha uma das opções:"
            if eh_primeira_interacao
            else f"Olá{saudacao_nome} Não entendi bem o que você precisa. Escolha uma das opções:"
        )
        await _mostrar_menu_opcoes(instance_name, token, phone, conversa_id, lead_id, intro)
        await _set_fluxo_async(conversa_id, {"etapa": "menu_inicial"})


# ---------------------------------------------------------------------------
# Loop proativo: detecta vagas criadas e notifica empresa via WhatsApp
# ---------------------------------------------------------------------------

# S-EMP-GES-11: teto folgado da consulta do loop. Com o filtro de etapa no banco, o conjunto
# real é pequeno (~42 conversas em 19/11/2026); o teto só existe para não ler sem limite e,
# se for atingido, gera log de aviso em vez de cortar em silêncio.
_NOTIFY_TETO_CONVERSAS = 1000


_ETAPAS_AGUARDANDO_FORMULARIO = ("aguardando_retorno_vaga", "aguardando_retorno_selecao")


def _texto_confirmacao_vaga_criada(
    eh_selecao: bool, titulo: str, numero_ref: str, com_menu: bool = True
) -> str:
    """S-EMP-GES-12: texto da confirmação de vaga/seleção criada, usado pelo loop de avisos e
    pelo endpoint `/empregabilidade/vaga-criada` (fonte única; antes ficava escrito dentro do
    loop). `com_menu=False` (D1) tira o bloco final "O que deseja fazer agora?" + menu: usado
    quando a conversa não está esperando o formulário (2ª vaga em diante pelo mesmo link) e a
    etapa não é trocada, para a empresa não responder ao menu achando que é outra etapa.
    O caminho de resposta (`_processar_empresa`) tem texto e menu próprios e não usa isto."""
    if eh_selecao:
        texto = (
            f"✅ *Processo seletivo cadastrado com sucesso!*\n\n"
            f"📋 *Título:* {titulo}\n"
            f"🔢 *Número de referência:* {numero_ref}\n\n"
            "A seleção já está visível para todas as unidades da rede CUCA. "
            "Os candidatos poderão se inscrever e a equipe irá gerenciar as candidaturas pelo portal."
        )
    else:
        texto = (
            f"✅ *Vaga cadastrada com sucesso!*\n\n"
            f"📋 *Título:* {titulo}\n"
            f"🔢 *Número da vaga:* {numero_ref}\n\n"
            "Nossa equipe irá revisar e publicar a vaga em breve."
        )
    if com_menu:
        texto += f"\n\nO que deseja fazer agora?\n{_MENU_ACOES_EMPRESA}"
    return texto


async def _avisar_transbordo_vaga_criada(
    conversa_id: str,
    vaga_id: str,
    empresa_nome: str,
    titulo: str,
    phone_number_id_origem: str,
    unidade_cuca: str | None = None,
) -> bool:
    """S-EMP-GES-11: avisa o contato de transbordo da Empregabilidade que há vaga/seleção
    criada pela empresa aguardando análise (template `transbordo_vaga_00`, S-EMP-AUD-027).

    Só avisa se a vaga ainda estiver em `pre_cadastro` (D2): o texto do template diz
    "aguardando análise", e uma vaga que a equipe já publicou não precisa de aviso. Se a
    leitura do status falhar, não avisa. Nunca propaga exceção — o aviso é best-effort e não
    pode impedir a confirmação à empresa nem a troca de etapa (AC9)."""
    try:
        def _buscar_status():
            res = supabase.table("vagas").select("status").eq("id", vaga_id).maybe_single().execute()
            data = getattr(res, "data", None) if res is not None else None
            if isinstance(data, list):  # defensivo: mocks podem devolver lista
                data = data[0] if data else {}
            return data or {}

        vaga = await _supabase_to_thread(_buscar_status)
        status = vaga.get("status")
        if status != "pre_cadastro":
            logger.info(
                "[empreg-notify] Aviso ao transbordo não enviado: vaga %s com status %r (só pre_cadastro avisa)",
                vaga_id, status,
            )
            return False

        from meta_adapter_inbound import _notificar_transbordo  # noqa: PLC0415
        return await _notificar_transbordo(
            conversa_id=conversa_id,
            modulo="Empregabilidade",
            unidade_cuca=unidade_cuca or None,
            phone_number_id_origem=phone_number_id_origem,
            lead_identificacao="",
            tag_finalidade="VagaCriada",
            parametros_override=[empresa_nome, titulo],
        )
    except Exception as exc:
        logger.warning(
            "[empreg-notify] Falha ao avisar o transbordo da vaga %s (conversa %s): %s",
            vaga_id, conversa_id, exc,
        )
        return False


async def processar_vaga_criada_portal(vaga_id: str, conversa_id: str) -> tuple[int, dict]:
    """S-EMP-GES-12: chamado pelo portal (`POST /empregabilidade/vaga-criada`) logo depois de a
    empresa criar uma vaga/seleção pelo link. Cada formulário enviado vira um envio, seja a 1ª
    ou a 13ª vaga pelo mesmo link — antes, da 2ª em diante, a marcação caía numa etapa que
    ninguém lia e nem a empresa nem o transbordo eram avisados.

    Devolve (status HTTP, corpo):
    - 404: vaga ou conversa não existe; 409: a conversa é de outra empresa. Nada é enviado.
    - Conversa esperando o formulário (`aguardando_retorno_*`, 1ª vaga): confirma com menu,
      troca a etapa para `menu_empresa_acoes` (mesmos campos do loop, com `etapa_esperada`) e,
      avisa o transbordo se ganhou a gravação — ou se perdeu para quem tratou OUTRA vaga
      (`ultima_vaga_id` diferente; ex.: dois formulários ao mesmo tempo). Se perdeu para quem
      tratou esta mesma vaga, não avisa (ele já avisou). Se a confirmação falhar → 502, sem aviso e
      sem trocar etapa: o portal grava a marcação e o loop/caminho de resposta entregam depois.
    - Outra etapa (2ª vaga em diante): confirma sem o menu (D1), não troca a etapa e avisa o
      transbordo mesmo se a confirmação falhar (aqui não há rede de segurança). 200.
    - Erro inesperado → 500. Logs só com ids."""
    try:
        def _buscar_vaga():
            return (
                supabase.table("vagas")
                .select("id, titulo, numero_vaga, tipo, status, empresa_id")
                .eq("id", vaga_id).maybe_single().execute()
            )

        def _buscar_conversa():
            return (
                supabase.table("conversas")
                .select("id, metadata, origem_id, lead_id, status, agente_tipo")
                .eq("id", conversa_id).maybe_single().execute()
            )

        def _dado(res):
            data = getattr(res, "data", None) if res is not None else None
            if isinstance(data, list):  # defensivo: mocks podem devolver lista
                data = data[0] if data else None
            return data or None

        vaga = _dado(await _supabase_to_thread(_buscar_vaga))
        if not vaga:
            logger.warning("[vaga-criada] vaga %s não encontrada", vaga_id)
            return 404, {"erro": "vaga não encontrada"}
        conversa = _dado(await _supabase_to_thread(_buscar_conversa))
        if not conversa:
            logger.warning("[vaga-criada] conversa %s não encontrada (vaga %s)", conversa_id, vaga_id)
            return 404, {"erro": "conversa não encontrada"}

        fluxo = ((conversa.get("metadata") or {}).get("empreg_fluxo")) or {}
        if str(fluxo.get("empresa_id") or "") != str(vaga.get("empresa_id") or ""):
            logger.warning(
                "[vaga-criada] conversa %s não é da empresa da vaga %s — nada enviado",
                conversa_id, vaga_id,
            )
            return 409, {"erro": "conversa de outra empresa"}

        etapa = fluxo.get("etapa", "")
        aguardando = etapa in _ETAPAS_AGUARDANDO_FORMULARIO
        instance_name = conversa.get("origem_id") or ""
        lead_id = conversa.get("lead_id") or ""

        phone = ""
        if lead_id:
            def _buscar_telefone():
                return supabase.table("leads").select("telefone").eq("id", lead_id).maybe_single().execute()
            lead = _dado(await _supabase_to_thread(_buscar_telefone)) or {}
            phone = lead.get("telefone") or ""

        eh_selecao = vaga.get("tipo") == "selecao_evento"
        titulo = vaga.get("titulo") or ("Processo Seletivo" if eh_selecao else "")
        numero = vaga.get("numero_vaga")
        numero_ref = f"#{numero}" if numero else f"...{str(vaga_id)[-6:].upper()}"
        empresa_nome = fluxo.get("empresa_nome_exibicao") or fluxo.get("empresa_nome", "")

        confirmacao = False
        if instance_name and phone:
            confirmacao = await _enviar(
                instance_name, "", phone,
                _texto_confirmacao_vaga_criada(eh_selecao, titulo, numero_ref, com_menu=aguardando),
                conversa_id=conversa_id, lead_id=lead_id,
            )
        else:
            logger.warning(
                "[vaga-criada] conversa %s sem origem_id ou sem telefone — confirmação não enviada",
                conversa_id,
            )

        etapa_trocada = False
        aviso = False
        if aguardando:
            if not confirmacao:
                logger.warning(
                    "[vaga-criada] confirmação falhou (conversa %s, vaga %s) — portal grava a marcação",
                    conversa_id, vaga_id,
                )
                return 502, {"confirmacao": False, "aviso_transbordo": False, "etapa_trocada": False}
            etapa_trocada = await _set_fluxo_async(conversa_id, {
                "perfil": "empresa",
                "etapa": "menu_empresa_acoes",
                "empresa_id": fluxo.get("empresa_id"),
                "empresa_nome": fluxo.get("empresa_nome", ""),
                "empresa_nome_exibicao": empresa_nome,
                "cnpj": fluxo.get("cnpj"),
                "ultima_vaga_id": vaga_id,
            }, etapa_esperada=etapa)
            if etapa_trocada:
                avisar = True
            else:
                # Perdeu a gravação. Quem ganhou só avisou ESTA vaga se gravou `ultima_vaga_id`
                # igual a ela (loop/caminho de resposta consumindo a marcação desta vaga). Se o
                # vencedor tratou outra vaga — ex.: dois formulários enviados ao mesmo tempo em
                # duas abas (O1 do @qa) — o aviso desta ninguém mandou: avisa aqui.
                try:
                    fluxo_atual = await _get_fluxo_async(conversa_id)
                    avisar = str(fluxo_atual.get("ultima_vaga_id") or "") != str(vaga_id)
                except Exception as exc_fluxo:
                    # Na dúvida, aviso em dobro é melhor que aviso perdido.
                    logger.warning(
                        "[vaga-criada] não releu a conversa %s após perder a etapa (vaga %s): %s",
                        conversa_id, vaga_id, exc_fluxo,
                    )
                    avisar = True
            if avisar:
                aviso = await _avisar_transbordo_vaga_criada(
                    conversa_id, vaga_id, empresa_nome, titulo,
                    phone_number_id_origem=instance_name, unidade_cuca=None,
                )
        elif instance_name:
            aviso = await _avisar_transbordo_vaga_criada(
                conversa_id, vaga_id, empresa_nome, titulo,
                phone_number_id_origem=instance_name, unidade_cuca=None,
            )

        logger.info(
            "[vaga-criada] conversa %s vaga %s: confirmacao=%s aviso=%s etapa_trocada=%s",
            conversa_id, vaga_id, confirmacao, aviso, etapa_trocada,
        )
        return 200, {"confirmacao": confirmacao, "aviso_transbordo": aviso, "etapa_trocada": etapa_trocada}
    except Exception as exc:
        logger.error(
            "[vaga-criada] erro inesperado (conversa %s, vaga %s): %s",
            conversa_id, vaga_id, exc, exc_info=True,
        )
        return 500, {"erro": "erro interno"}


async def _empregabilidade_notify_tick():
    """Executa uma iteração do loop proativo de empregabilidade."""
    def _buscar_conversas_pendentes():
        # S-EMP-GES-11: a etapa é filtrada no próprio banco, com ordem estável. Antes eram
        # 200 conversas quaisquer (sem ordem) de ~2.300 abertas, e as que esperavam aviso
        # podiam ficar fora do lote indefinidamente. Lê tudo antes de processar (sem paginar
        # enquanto envia: cada conversa processada sai do filtro).
        return (
            supabase.table("conversas")
            .select("id, metadata, origem_id, lead_id")
            .eq("agente_tipo", "Empregabilidade")
            .in_("status", ["ativa", "aberta"])
            .in_("metadata->empreg_fluxo->>etapa", list(_ETAPAS_NOTIFY_PORTAL))
            .order("updated_at")
            .order("id")
            .limit(_NOTIFY_TETO_CONVERSAS)
            .execute()
        )

    res = await _supabase_to_thread(_buscar_conversas_pendentes)
    if len(res.data or []) >= _NOTIFY_TETO_CONVERSAS:
        logger.warning(
            "[empreg-notify] Teto de %s conversas atingido na consulta do loop — pode haver "
            "conversas esperando aviso fora deste lote",
            _NOTIFY_TETO_CONVERSAS,
        )

    conversas_elegiveis = []
    lead_ids = []
    for c in res.data or []:
        metadata = c.get("metadata") or {}
        fluxo = metadata.get("empreg_fluxo") or {}
        etapa_c = fluxo.get("etapa", "")
        if etapa_c not in _ETAPAS_NOTIFY_PORTAL:
            continue
        conversa_id = c["id"]
        lead_id = c.get("lead_id", "")
        instance_name = c.get("origem_id", "")
        if not instance_name:
            logger.warning("[empreg-notify] origem_id ausente na conversa %s — skipping", conversa_id)
            continue
        conversas_elegiveis.append((c, fluxo, etapa_c))
        if lead_id:
            lead_ids.append(lead_id)

    telefone_por_lead = {}
    if lead_ids:
        def _buscar_telefones_leads():
            return supabase.table("leads").select("id, telefone").in_("id", list(dict.fromkeys(lead_ids))).execute()

        leads_res = await _supabase_to_thread(_buscar_telefones_leads)
        telefone_por_lead = {
            row["id"]: row.get("telefone", "")
            for row in (leads_res.data or [])
        }

    for c, fluxo, etapa_c in conversas_elegiveis:
        conversa_id = c["id"]
        lead_id = c.get("lead_id", "")
        instance_name = c.get("origem_id", "")
        token = ""
        unidade_cuca = ""
        phone = telefone_por_lead.get(lead_id, "")

        if not phone:
            logger.warning("[empreg-notify] telefone do lead ausente — conversa %s skipped", conversa_id)
            continue

        empresa_id = fluxo.get("empresa_id")
        empresa_nome = fluxo.get("empresa_nome_exibicao") or fluxo.get("empresa_nome", "")

        # --- Notificação de vaga criada ---
        if etapa_c == "aguardando_retorno_vaga":
            vaga_criada_id = fluxo.get("vaga_criada_id")
            if not vaga_criada_id:
                continue
            vaga_numero = fluxo.get("vaga_numero")
            vaga_titulo = fluxo.get("vaga_titulo", "")
            numero_ref = f"#{vaga_numero}" if vaga_numero else f"...{vaga_criada_id[-6:].upper()}"

            _ok = await _enviar(
                instance_name, token, phone,
                _texto_confirmacao_vaga_criada(False, vaga_titulo, numero_ref),
                conversa_id=conversa_id, lead_id=lead_id,
            )
            if _ok:
                _gravou = await _set_fluxo_async(conversa_id, {
                    "perfil": "empresa",
                    "etapa": "menu_empresa_acoes",
                    "empresa_id": empresa_id,
                    "empresa_nome": fluxo.get("empresa_nome", ""),
                    "empresa_nome_exibicao": empresa_nome,
                    "cnpj": fluxo.get("cnpj"),
                    "ultima_vaga_id": vaga_criada_id,
                }, etapa_esperada=etapa_c)
                logger.info(f"[empreg-notify] Notificação de criação enviada para conversa {conversa_id} — vaga {numero_ref}")
                # S-EMP-AUD-027: avisa o contato de transbordo da Empregabilidade (mesmo contato
                # que já recebe pedido de atendente humano, modulo="Empregabilidade") pra equipe
                # decidir publicar a vaga ou contatar a empresa. Best-effort — nunca propaga
                # exceção. S-EMP-GES-11: só avisa quem "ganhou" a etapa (se o caminho de
                # resposta trocou a etapa antes, é ele quem avisa) e só se a vaga ainda estiver
                # em pre_cadastro.
                if _gravou:
                    await _avisar_transbordo_vaga_criada(
                        conversa_id, vaga_criada_id, empresa_nome, vaga_titulo,
                        phone_number_id_origem=instance_name, unidade_cuca=unidade_cuca or None,
                    )

        # --- SQS-49: Notificação de seleção por evento criada ---
        elif etapa_c == "aguardando_retorno_selecao":
            selecao_criada_id = fluxo.get("vaga_criada_id")
            if not selecao_criada_id:
                continue
            selecao_titulo = fluxo.get("vaga_titulo", "Processo Seletivo")
            selecao_numero = fluxo.get("vaga_numero")
            numero_ref = f"#{selecao_numero}" if selecao_numero else f"...{selecao_criada_id[-6:].upper()}"
            _ok = await _enviar(
                instance_name, token, phone,
                _texto_confirmacao_vaga_criada(True, selecao_titulo, numero_ref),
                conversa_id=conversa_id, lead_id=lead_id,
            )
            if _ok:
                _gravou = await _set_fluxo_async(conversa_id, {
                    "perfil": "empresa",
                    "etapa": "menu_empresa_acoes",
                    "empresa_id": empresa_id,
                    "empresa_nome": fluxo.get("empresa_nome", ""),
                    "empresa_nome_exibicao": empresa_nome,
                    "cnpj": fluxo.get("cnpj"),
                    "ultima_vaga_id": selecao_criada_id,
                }, etapa_esperada=etapa_c)
                logger.info(f"[empreg-notify] Seleção por evento confirmada para conversa {conversa_id} — ref {numero_ref}")
                # S-EMP-AUD-027 + S-EMP-GES-11: mesmo aviso de transbordo do caso "vaga criada" acima.
                if _gravou:
                    await _avisar_transbordo_vaga_criada(
                        conversa_id, selecao_criada_id, empresa_nome, selecao_titulo,
                        phone_number_id_origem=instance_name, unidade_cuca=unidade_cuca or None,
                    )

        # --- Notificação de edição confirmada ---
        elif etapa_c == "aguardando_retorno_edicao":
            vaga_editada_id = fluxo.get("vaga_editada_id")
            if not vaga_editada_id:
                continue
            vaga_titulo = fluxo.get("vaga_editada_titulo", "")
            vaga_unidade = fluxo.get("vaga_editada_unidade", "")

            _ok = await _enviar(
                instance_name, token, phone,
                f"✅ *Alterações recebidas com sucesso!*\n\n"
                f"📋 *Vaga:* {vaga_titulo}\n\n"
                f"A equipe CUCA {vaga_unidade or unidade_cuca} irá revisar as alterações antes de a vaga voltar a aceitar candidaturas.\n\n"
                f"O que deseja fazer agora?\n{_MENU_ACOES_EMPRESA}",
                conversa_id=conversa_id, lead_id=lead_id,
            )
            if _ok:
                await _set_fluxo_async(conversa_id, {
                    "perfil": "empresa",
                    "etapa": "menu_empresa_acoes",
                    "empresa_id": empresa_id,
                    "empresa_nome": fluxo.get("empresa_nome", ""),
                    "empresa_nome_exibicao": empresa_nome,
                    "cnpj": fluxo.get("cnpj"),
                }, etapa_esperada=etapa_c)
                logger.info(f"[empreg-notify] Confirmação de edição enviada para conversa {conversa_id} — vaga {vaga_editada_id}")

        # --- Notificação de candidatura confirmada (candidato) ---
        elif etapa_c == "aguardando_confirmacao_candidatura":
            candidatura_id = fluxo.get("candidatura_criada_id")
            # SQS-58 (achado do Junior 2026-08-13): o currículo público não
            # preenche candidatura_criada_id — preenche curriculo_publico_salvo
            # (gravado pela rota /api/empregabilidade/curriculo/publico). Sem
            # isso, o loop proativo nunca disparava pra esse fluxo: o
            # candidato só recebia a confirmação se mandasse outra mensagem
            # (fallback reativo em _processar_publico), nunca sozinho ao
            # voltar pro WhatsApp — o "não volta" reportado.
            curriculo_publico_salvo = fluxo.get("curriculo_publico_salvo")
            if not candidatura_id and not curriculo_publico_salvo:
                continue
            eh_banco_talentos = fluxo.get("banco_talentos", False)
            if eh_banco_talentos:
                # 2026-09 (achado de auditoria de conversas reais, 01/09): inclui o código
                # de acompanhamento, mesmo cálculo já usado no `else` (vaga específica)
                # logo abaixo. `candidatura_id` pode ser None quando só
                # `curriculo_publico_salvo` está presente (guard na linha 6148).
                candidatura_codigo = fluxo.get("candidatura_codigo")
                codigo_bt = candidatura_codigo or (candidatura_id or "").replace("-", "")[-6:].upper()
                linha_codigo = f"\n\n🔢 *Número de acompanhamento:* *{codigo_bt}*" if codigo_bt else ""
                _ok = await _enviar(
                    instance_name, token, phone,
                    "✅ *Currículo salvo com sucesso!*\n\n"
                    "Seu currículo foi cadastrado no banco de talentos da rede CUCA. "
                    "Assim que surgir uma oportunidade compatível com seu perfil e área de interesse, "
                    f"nossa equipe entrará em contato diretamente por aqui. 🎯{linha_codigo}\n\n"
                    "Obrigado por confiar na CUCA!\n\n"
                    "Deseja ver as *vagas abertas* ou encerrar por aqui?\n"
                    "Responda *vagas* para ver oportunidades ou *encerrar*.",
                    conversa_id=conversa_id, lead_id=lead_id,
                )
                if _ok:
                    await _set_fluxo_async(conversa_id, {
                        "etapa": "candidatura_confirmada",
                        "perfil": "publico",
                    }, etapa_esperada=etapa_c)
                    logger.info(f"[empreg-notify] Banco de talentos confirmado para conversa {conversa_id}")
            else:
                candidatura_codigo = fluxo.get("candidatura_codigo")
                codigo = candidatura_codigo or candidatura_id.replace("-", "")[-6:].upper()
                # S37C-02: Mensagem 1 — confirmação com o código
                _ok = await _enviar(
                    instance_name, token, phone,
                    f"🎉 *Candidatura recebida com sucesso!*\n\n"
                    f"🔢 *Número de acompanhamento:* *{codigo}*\n\n"
                    "Guarde esse número! Com ele você pode verificar o status da sua candidatura a qualquer momento. ✅",
                    conversa_id=conversa_id, lead_id=lead_id,
                )
                # S37C-02: Mensagem 2 — oferta de nova candidatura (best-effort)
                await _enviar(
                    instance_name, token, phone,
                    "Deseja se candidatar a outra vaga da CUCA? 👀\n\n"
                    "Responda *outra* para ver mais vagas ou *encerrar* para finalizar.",
                    conversa_id=conversa_id, lead_id=lead_id,
                )
                # S37C-04/05: salva histórico e prefill somente após envio principal (AC #11)
                if _ok:
                    vaga_confirmada = fluxo.get("vaga_id_selecionada")
                    historico = list(fluxo.get("historico_vagas_aplicadas") or [])
                    if vaga_confirmada and vaga_confirmada not in historico:
                        historico.append(vaga_confirmada)
                    await _set_fluxo_async(conversa_id, {
                        "etapa": "pos_candidatura",  # S37C-01
                        "perfil": "publico",
                        "ultima_candidatura_codigo": codigo,
                        "historico_vagas_aplicadas": historico,
                        "nome_candidato_prefill": fluxo.get("nome_candidato", ""),
                    }, etapa_esperada=etapa_c)
                    logger.info(f"[empreg-notify] Confirmação enviada → pos_candidatura para conversa {conversa_id} — código {codigo}")


async def empregabilidade_notify_loop():
    """
    Roda em background a cada 20s.
    Detecta conversas em aguardando_retorno_vaga com vaga_criada_id já preenchido
    pelo portal e envia a confirmação via WhatsApp sem esperar nova mensagem.
    """
    import asyncio

    logger.info("[empreg-notify] Loop de notificação de vagas iniciado.")
    while True:
        try:
            await _empregabilidade_notify_tick()
        except Exception as e:
            logger.error(f"[empreg-notify] Erro no loop: {e}")

        await asyncio.sleep(20)
