# whatsapp-api

API server-side do assistente financeiro via WhatsApp. O agente de IA do n8n chama estas rotas como ferramentas. A API lê e altera os lançamentos do usuário no Firestore com o Firebase Admin SDK, e o navegador nunca fala com ela.

Issue: #28

## Segurança

| Item | Como funciona |
| --- | --- |
| Autenticação | O header `x-api-key` (ou `Authorization: Bearer`) deve bater com `WHATSAPP_API_KEY`. A comparação é feita em tempo constante. |
| Usuário | Vem só do telefone verificado do remetente, resolvido pelo vínculo ativo em `whatsapp_links/{telefone}` (criado pelo próprio usuário, ver abaixo). A IA nunca escolhe o uid. O `accountId` do Chatwoot precisa bater com o do vínculo, e a conta precisa estar ativa. `WHATSAPP_PHONE_LINKS` (manual) é opcional e fica só como reserva durante a migração; o vínculo gravado tem prioridade. |
| Isolamento | Toda leitura e escrita fica em `users/{uid}/...`. Um lançamento de outro usuário retorna 404. |
| Escrita | É feita em duas etapas: `preparar` devolve um resumo e `confirmar` executa. A confirmação expira em 10 minutos. |
| Idempotência | Usa `idempotency_receipts/whatsapp_{confirmation_id}`, criado de forma atômica. Confirmar duas vezes não duplica o lançamento. |
| Conflito | Se o lançamento mudou (`updated_at`) entre preparar e confirmar, a resposta é 409 e nada é alterado. |
| Exclusão | É um arquivamento (`archived: true`), que pode ser revertido no app. |
| Auditoria | Grava em `audit_logs` com `actor_type: integration` e `source_channel: future_integration`. |
| Logs | Registram só a rota, o status, o código, a duração e o hash do telefone. Não registram valores, o corpo da requisição nem o telefone. |
| Contrato | Todo registro novo ou alterado passa por `validateFinanceRecord` (`src/domain/records`). Os registros não guardam telefone. |

## Vínculo seguro conta ↔ WhatsApp (issue #40)

1. Em **Configurações → WhatsApp**, o usuário autenticado e ativo clica em "Gerar código". O app sorteia 8 caracteres (alfabeto sem 0/O/1/I/L) e grava só o SHA-256 em `whatsapp_link_codes/{hash}`, com `owner_uid`, `status: pending` e validade de 10 minutos (as regras limitam a 15).
2. O usuário envia o código pelo WhatsApp. O n8n reconhece o formato e chama `vinculo/confirmar` direto, sem a IA, com o telefone do remetente do webhook assinado do Chatwoot.
3. A API confere o código (existe, pendente, não expirado), a conta (ativa) e grava `whatsapp_links/{telefone}` numa transação, marcando o código como usado. Um telefone ativo em outra conta é recusado (409). Vincular um telefone novo revoga o anterior da mesma conta.
4. Depois de 5 códigos inválidos em 1 hora, o telefone fica bloqueado para novas tentativas (429) até a janela passar (`whatsapp_link_attempts/{hash do telefone}`, só servidor).
5. O usuário vê o número mascarado e desvincula no mesmo card. A revogação só troca `status`, `revoked_at` e `revoked_by` (regras) e vale na próxima mensagem, inclusive para confirmações pendentes.

| Rota | Campos | Retorno |
| --- | --- | --- |
| `/internal/whatsapp/vinculo/confirmar` | `telefone`, `accountId`, `codigo` | `{ vinculado: true, ja_vinculado }` ou erro `LINK_CODE_INVALID` (400), `ACCOUNT_NOT_ACTIVE` (403), `PHONE_LINKED_OTHER_ACCOUNT` (409), `LINK_TOO_MANY_ATTEMPTS` (429) |
| `/internal/whatsapp/vinculo/status` | `telefone`, `accountId` | `{ vinculado: true, acesso }` ou `{ vinculado: false, motivo, mensagem? }` (para o n8n responder a telefone desconhecido ou sem acesso sem chamar a IA) |

O código e o telefone nunca vão para os logs (só o hash do telefone). Auditoria: `whatsapp.link_created` em `users/{uid}/audit_logs`.

## Direito de uso: assinatura ou cortesia

O assistente no WhatsApp é do Premium. A API decide se a conta pode usar o canal:

- **Cortesia:** `whatsapp_comp_access/{uid}` com `status: active`. Só um admin ativo concede ou revoga, pelo painel **Usuários do sistema** (botão "Assistente cortesia"). Serve para sócios e testes.
- **Assinatura:** `billing_subscriptions/{uid}`, gravada só pelo servidor a partir dos webhooks do Stripe. Libera com `trialing`, `active` ou `past_due` (o Stripe ainda tenta cobrar). `canceled`, `unpaid`, `incomplete` e outros bloqueiam.

`WHATSAPP_ACCESS_MODE` controla a exigência:

| Valor | Efeito |
| --- | --- |
| `open` (padrão) | Comportamento anterior: qualquer número vinculado usa o assistente. |
| `entitlement` | Exige cortesia ativa ou assinatura em dia. Sem isso, `vinculo/status` devolve `{ vinculado: false, motivo: "WHATSAPP_ACCESS_REQUIRED", assinatura, mensagem }` e as demais rotas respondem 403 `WHATSAPP_ACCESS_REQUIRED`. |

Rollout seguro: conceda a cortesia a quem precisa **antes** de trocar para `entitlement`.

**Número principal (Premium pelo Stripe):** o telefone informado no pagamento fica em `billing_subscriptions/{uid}.phone`. Só esse número usa o Premium no WhatsApp; outro número vinculado à mesma conta recebe `assinatura: "phone_mismatch"` e a mensagem para usar o número do pagamento ou trocá-lo em "Gerenciar assinatura". A cortesia do admin não depende do telefone.

### Limite diário por usuário

Mesmo com Premium ou cortesia, cada conta tem um teto por dia (dia UTC, o mesmo do consumo em `users/{uid}/usage`):

| Variável | Padrão | Efeito |
| --- | --- | --- |
| `WHATSAPP_DAILY_MESSAGE_LIMIT` | `100` | Mensagens novas por dia. Acima disso, `mensagem/registrar` devolve `{ duplicada: false, limite_atingido: true, mensagem }` para o n8n responder sem chamar o agente. |
| `WHATSAPP_DAILY_TOOL_LIMIT` | `400` | Ferramentas por dia. Acima disso, as rotas respondem 429 `DAILY_LIMIT_REACHED` com a mensagem no idioma do usuário (proteção contra loop do agente). |
| `WHATSAPP_DAILY_DOCUMENT_LIMIT` | `20` | Comprovantes/faturas (imagem ou PDF) lidos com IA por dia. A rota `documento/autorizar` responde `permitido: false` com a mensagem pronta quando passa do teto. |

`0` desliga o limite. A contagem fica em memória e, quando a conta aparece pela primeira vez no dia, parte do que já está gravado no consumo do dia (reiniciar a API não zera). `notificacoes/parar` não conta.

## Checkout e portal (criados pelo servidor)

O Dashboard chama um webhook público do n8n, que repassa (com a `x-api-key`) para:

- `POST /internal/billing/checkout` com `{ "idToken": "<ID token do Firebase>" }`: confere o token (inclusive revogação), exige conta `active` e cadastro completo (`user_onboarding/{uid}`: país e WhatsApp). Cria (ou reaproveita) o cliente Stripe com e-mail, nome e telefone, e abre uma sessão de assinatura com o preço do país (`BR` → `STRIPE_PRICE_BRL`; demais → `STRIPE_PRICE_EUR`), `client_reference_id` = uid, metadados com uid e WhatsApp, e 7 dias grátis só na primeira assinatura. Quem já assina recebe `{ jaAssinante: true }`.
- `POST /internal/billing/portal` com o mesmo corpo: abre o portal do cliente Stripe da própria conta.

Configuração (todas opcionais; sem elas as rotas respondem 503): `STRIPE_SECRET_KEY` (ou `_FILE`, chave restrita), `STRIPE_PRICE_BRL`, `STRIPE_PRICE_EUR`, `APP_URL` (para onde o Stripe volta).

Permissões da chave restrita: **Customers: Write**, **Checkout Sessions: Write**, **Customer portal: Write**. Nada mais.

## Exclusão de conta (LGPD/GDPR)

Mesma rota e mesmo relay do n8n que o checkout: `POST /internal/billing` com a ação no corpo.

- `{ "acao": "excluir_conta", "idToken": "...", "confirmacao": "<e-mail da conta>" }`: o próprio usuário. Exige um login recente (o Dashboard pede a senha de novo; `auth_time` de até 10 minutos) e o e-mail digitado. Contas admin/owner não se excluem por aqui.
- `{ "acao": "excluir_usuario", "idToken": "...", "uid": "<conta>", "confirmacao": "<e-mail da conta>" }`: um admin ativo exclui outra conta. Nunca a própria nem o owner. Admin só o owner exclui.

O que acontece, em ordem (repetir depois de uma falha continua de onde parou):

1. O perfil vira `inactive` e as sessões são revogadas.
2. O cliente no Stripe é apagado (`DELETE /v1/customers/{id}`), o que cancela a assinatura na hora. As faturas continuam no Stripe para fins fiscais. Se a conta tem cliente Stripe e `STRIPE_SECRET_KEY` não está configurada, responde 503 `STRIPE_REQUIRED` e não apaga nada além do bloqueio.
3. Apaga `users/{uid}` com **todas** as subcoleções (`recursiveDelete`, inclusive as que surgirem no futuro), `user_onboarding/{uid}`, `whatsapp_links`, `whatsapp_link_codes`, `whatsapp_link_attempts` dos telefones da conta, `whatsapp_comp_access/{uid}`, `billing_subscriptions/{uid}`, `billing_customers` e `billing_stripe_subscriptions`.
4. Anonimiza o que é de outras pessoas mas cita a conta: logs de auditoria dos admins (`details.target_uid`/`target_email`) e referências compartilhadas criadas por ela (`owner_uid`/`owner_email`).
5. Apaga o login no Firebase Authentication.
6. Confere que nada sobrou (senão responde 500 `DELETION_INCOMPLETE` com a lista) e grava `account_deletions/{sha256 do uid}` só com contagens, data e quem pediu.

A lista completa fica em `ACCOUNT_DATA_LOCATIONS` (`src/accountDeletion.js`). **Ao criar uma coleção nova com dado de usuário, inclua-a lá e no store.**

A busca nos logs dos admins usa o índice de grupo `audit_logs.details.target_uid` (`firestore.indexes.json`, publique com `firebase deploy --only firestore:indexes`). Sem o índice, a API varre os logs de cada admin/owner (funciona, só é mais lento).

A chave restrita do Stripe já tem o que precisa (**Customers: Write** inclui apagar cliente).

Fora do alcance da API (apagar à mão se for o caso): conversas no Chatwoot/WhatsApp e eventos no Sentry.

## Webhook do Stripe

`POST /internal/stripe/webhook` (com a mesma `x-api-key`) recebe os eventos do Stripe repassados pelo n8n. O n8n é só o carteiro: ele precisa repassar o **corpo cru** e o cabeçalho `stripe-signature`, e a API confere a assinatura de novo (HMAC-SHA256, tolerância de 5 minutos) com `STRIPE_WEBHOOK_SECRET` (ou `STRIPE_WEBHOOK_SECRET_FILE`). Sem o segredo, a rota responde 503 e nada é gravado.

| Evento | Efeito |
| --- | --- |
| `checkout.session.completed` | Liga cliente Stripe ↔ uid (vem de `client_reference_id`, que o Dashboard acrescenta ao link de pagamento) e grava o telefone do checkout. |
| `customer.subscription.created/updated/deleted` | Atualiza status, fim do período e cancelamento. Se chegar antes do checkout, fica guardado e é aplicado depois. Evento atrasado de assinatura antiga não derruba a nova. |
| `customer.updated` | Troca do telefone pelo portal do cliente atualiza o número principal. |

Coleções (só o servidor grava): `billing_webhook_events` (idempotência), `billing_customers`, `billing_stripe_subscriptions` e `billing_subscriptions/{uid}` (o que o Dashboard e a API leem). Falha ao gravar responde 500 e libera o evento para o reenvio do Stripe.

## Limite de requisições (rate limit)

Contador em memória (`src/rateLimit.js`), janela fixa. Ao passar do limite a API responde `429 RATE_LIMITED` com `detalhes.limite` e `detalhes.tente_em_segundos`, antes de ler o banco ou chamar o Stripe.

| Limite | Chave | Padrão |
|---|---|---|
| `phone` | telefone (normalizado) | 30 por minuto, qualquer rota do WhatsApp |
| `user` | uid resolvido | 60 por minuto |
| `userWrite` | uid | 20 por minuto em `acoes/preparar`, `acoes/confirmar` e `acoes/cancelar` |
| `linkConfirm` | telefone | 10 a cada 10 min em `vinculo/confirmar` (soma ao bloqueio de 5 erros/hora) |
| `billingToken` | hash do ID token | 10 por minuto em checkout/portal/exclusão |
| `billingGlobal` | — | 120 por minuto no total das rotas de cobrança |

O webhook do Stripe não tem limite (é assinado e o Stripe reenvia). Com mais de uma réplica cada uma conta separado.

## Mensagens repetidas (deduplicação)

`POST /internal/whatsapp/mensagem/registrar` com `{ telefone, accountId, mensagemId }` (o `id` da mensagem do Chatwoot). Responde `{ duplicada: false }` na primeira vez e `{ duplicada: true }` nas repetidas. O n8n chama logo depois de conferir a assinatura do Chatwoot e para o fluxo quando `duplicada` é `true`.

Grava `whatsapp_inbound_messages/{sha256(conta:id)}` com `create()` (atômico) e guarda só hashes e `expires_at` (+3 dias), nunca o texto. A própria API apaga os vencidos: um minuto depois de subir e depois a cada 6 horas, até 2.000 por rodada (lotes de 200), lendo só os documentos vencidos. `INBOUND_CLEANUP_INTERVAL_MS` muda o intervalo (`0` desliga). Não depende do TTL do Firestore, que não existe no plano gratuito.

O webhook do Stripe já era idempotente (`billing_webhook_events/{eventId}`), e confirmar um lançamento duas vezes não grava duas vezes (`idempotency_receipts`).

## Rotas

Todas as rotas são `POST` com corpo JSON contendo `telefone` e `accountId` (conta do Chatwoot). `GET /health` não pede autenticação e não toca no banco. `GET /internal/health` (com `x-api-key`) faz uma leitura mínima no Firestore e responde 200 `{ ok: true, banco: 'ok' }` ou 503 com `motivo` (`COTA_ESGOTADA`, `TIMEOUT`, `INDISPONIVEL`, `ERRO`); é usada pelo monitor do n8n a cada 5 min (288 leituras/dia) e limitada a 10 chamadas/min.

### Leitura

| Rota | Campos extras | Retorno |
| --- | --- | --- |
| `/internal/whatsapp/despesas` | `competencia` (YYYY-MM, padrão: mês atual) | Mesmo contrato da API readonly atual: `totalDespesas`, `despesasPagas`, `quantidadeDespesas`, `quantidadePagas` |
| `/internal/whatsapp/resumo` | `competencia` ou `competencia_inicio` + `competencia_fim` | Despesas (total, pagas, em aberto), receitas (total, recebidas, pendentes), saldo realizado e saldo previsto, já formatados em R$ |
| `/internal/whatsapp/lancamentos` | `competencia`, `tipo` (despesa/receita), `status` ("em aberto", "Pago"...), `categoria`, `busca`, `forma_pagamento`, `limite` (máx. 50) | Lista com `id`, descrição, valor, status, categoria e vencimento, além do total filtrado |
| `/internal/whatsapp/categorias` | `competencia` ou `competencia_inicio` + `competencia_fim` | Despesas por categoria, com total, pago, em aberto e % |
| `/internal/whatsapp/vencimentos` | `dias` (0–90, padrão 7) | Contas atrasadas e contas a vencer até hoje + `dias` |
| `/internal/whatsapp/opcoes` | `macro` (opcional) | Macros, categorias (globais + pessoais) e formas de pagamento já usadas, para oferecer como opções no cadastro |
| `/internal/whatsapp/planejamento/diagnostico` | `competencia` (opcional, padrão mês atual) | Entradas líquidas, compromissos (fixas + parcelas + regras %), variáveis, saldo com o que está lançado, saldo previsto pela média de variáveis, teto de variáveis para não ficar no vermelho, maiores categorias e `resposta_usuario` pronta. `status: sem_resumo` quando o Dashboard ainda não gravou o resumo do mês |
| `/internal/whatsapp/planejamento/projecao` | `competencia_inicio` (padrão mês atual), `competencia_fim` (AAAA-MM) ou `ate` (texto do mês, ex.: "junho", "hasta junio"; próxima ocorrência), ou `texto_usuario` (mensagem original; "até/hasta + mês"), nessa ordem, com prioridade sobre `meses`, ou `meses` (1–12, padrão 6), `teto_variaveis` e `cortes` (`[{categoria, valor}]`, até 10) opcionais | Saldo mês a mês e acumulado em dois cenários: sem ajuste (variáveis = média dos 3 meses fechados) e com plano (teto simulado, ou orçamento total salvo menos compromissos, menos cortes). Na simulação, `orcamento_total_sugerido` (teto + compromissos do primeiro mês aberto) é o valor para salvar o plano com `orcamento/definir` (total). Só leitura |
| `/internal/whatsapp/planejamento/acompanhamento` | `competencia` (padrão mês atual) | "Como está meu plano?": plano salvo = orçamento total. Teto de variáveis (orçamento total − compromissos), variáveis lançados, quanto resta e por dia, ritmo do mês, meta de sobra (entradas − orçamento total) e sobra seguindo o plano; `estado` ok/alerta/estourado; limites de categoria estourados ou no ritmo de estourar. `sem_plano` sem orçamento total. Só leitura |

Em `registrar_despesa`, a API conduz o cadastro: enquanto faltar macro, categoria ou forma de pagamento, `acoes/preparar` devolve 400 com `MACRO_REQUIRED`, `CATEGORY_REQUIRED`, `CATEGORY_NOT_FOUND`, `CATEGORY_MACRO_MISMATCH` ou `PAYMENT_REQUIRED`. O erro traz `detalhes.pergunta` e `detalhes.opcoes` (até 10; se houver mais, 9 + "Outra"), e a mensagem já inclui a linha `[opcoes: ...]` que o n8n transforma em botões. A macro é deduzida quando a categoria existe em uma só macro. A comparação ignora acento e maiúsculas e aceita a opção cortada pelo WhatsApp (terminada em "…"). A forma de pagamento reaproveita a grafia de uma já usada.

Em `resumo` e `categorias`, um período de até 24 meses pode ser pedido com `competencia_inicio` e `competencia_fim` (`YYYY-MM`). Sem `competencia_fim`, o fim é o mês atual. A resposta de período traz `periodo` (início, fim, meses) no lugar de `competencia`, e `resumo` inclui `por_mes` com os totais de cada mês.

Regras de cálculo:

- Cancelados e arquivados ficam de fora.
- Para despesas, "em aberto" significa `Em aberto`, `Vencido` ou sem status.
- O valor de uma receita é `liquido` e, na falta dele, `amount`. É a mesma regra do dashboard.

### Escrita (sempre em duas etapas)

`POST /internal/whatsapp/acoes/preparar`

```json
{ "telefone": "+...", "accountId": 3, "acao": "registrar_despesa",
  "dados": { "descricao": "Farmácia", "valor": "123,45", "categoria": "Cuidados pessoais", "forma_pagamento": "Pix", "vencimento": "2026-11-20" } }
```

| `acao` | `dados` |
| --- | --- |
| `registrar_despesa` | `descricao`*, `valor`*, `categoria`*, `forma_pagamento`*, `macro_categoria` (se a categoria existir em mais de uma macro), `data`, `vencimento`, `competencia`, `status` (Em aberto/Pago), `pessoa` |
| `registrar_receita` | `descricao`*, `valor`*, `categoria`, `data`, `competencia`, `status` (Pago/Pendente), `pessoa` |
| `marcar_pago` | `lancamento_id`*, ou em lote: `lancamento_ids` (lista, até 50) ou `vencimento` (AAAA-MM-DD, todos os em aberto do dia); um único "sim" paga todos e a resposta diz quantos foram pagos de verdade |
| `editar` | `lancamento_id`*, `alteracoes`* com `descricao`, `valor`, `categoria`, `macro_categoria`, `vencimento`, `data`, `competencia`, `status`, `forma_pagamento` ou `pessoa` |
| `excluir` | `lancamento_id`* (o lançamento é arquivado) |

**Compra parcelada** (`registrar_despesa` com `parcelas`): informe `parcelas` (2 a 120, aceita "21x"), `valor_parcela` **ou** `valor_total` (nunca os dois; `valor` sozinho dá `INSTALLMENT_AMOUNT_REQUIRED`) e, opcionalmente, `vencimento` (data da 1ª parcela) ou `dia_vencimento` (1–31: o próximo dia X a partir de hoje; sem nenhum, um mês depois da compra). A API grava as N parcelas de uma vez (lote único, ids fixos `whatsapp_<id>_<n>`), no mesmo formato da tela Parcelamentos (`parent_id`, `installment_no`, `total_installments`, `is_installment`, `purchase_name`, descrição "Cama (1/21)"). Com `valor_total`, o centavo que sobra vai para a última parcela. A resposta traz `parcelamento` e a frase pronta em `resposta_usuario`.

A resposta traz `confirmation_id` e o `resumo` que deve ser mostrado ao usuário. Só existe uma ação pendente por vez: preparar uma nova cancela a anterior. Em `confirmar` e `cancelar`, o `confirmation_id` é opcional; sem ele (ou com `"ultima"`), a ação usada é a pendente mais recente do usuário, o que permite ao agente confirmar sem guardar o id entre mensagens. Depois disso:

- `POST /internal/whatsapp/acoes/confirmar` com `{ telefone, accountId, confirmation_id }` executa a ação. Se a ação já foi executada, a resposta é `ja_executado`.
- `POST /internal/whatsapp/acoes/cancelar` com `{ telefone, accountId, confirmation_id }` cancela a ação.

### Erros

Formato: `{ "erro": { "codigo": "...", "mensagem": "..." } }`.

| Status | Significado |
| --- | --- |
| 400 | Entrada inválida |
| 401 | Chave ausente ou inválida |
| 403 | Telefone ou conta não vinculados, conta inativa ou sem direito de uso (`WHATSAPP_ACCESS_REQUIRED`) |
| 404 | Não encontrado |
| 409 | Conflito, ação já paga ou ação cancelada |
| 410 | Confirmação expirada |
| 422 | Contrato de dados violado |

## Deploy no Portainer (Docker Swarm com secrets)

Toda variável aceita a forma `NOME_FILE`, que aponta para um arquivo. É assim que o Swarm entrega os secrets, em `/run/secrets/...`. A credencial do Firebase usa `GOOGLE_APPLICATION_CREDENTIALS` apontando para o secret.

1. A cada merge na `main` que mexa no serviço, o workflow `whatsapp-api image` publica a imagem `ghcr.io/jadsonlucaas/finance-control-whatsapp-api:latest`. Se o pacote no GHCR for privado, cadastre o registry `ghcr.io` em **Portainer > Registries**, com um token que tenha `read:packages`.
2. Crie os 3 secrets listados em `stack.example.yml`.
3. Crie a stack em **Stacks > Add stack**, colando o `stack.example.yml` com o nome da rede do n8n.

## Deploy (Docker, mesma rede do n8n)

```bash
# na raiz do repositório
docker build -f services/whatsapp-api/Dockerfile -t finance-control-whatsapp-api .
docker run -d --name financecontrol_whatsapp_api_dev --network <rede-do-n8n> \
  --env-file services/whatsapp-api/.env \
  finance-control-whatsapp-api
```

1. Copie `.env.example` para `.env`, que não é versionado.
2. Gere `WHATSAPP_API_KEY` com `openssl rand -hex 32`. Use uma chave **nova**, sem reaproveitar a da API readonly.
3. (Opcional) `WHATSAPP_PHONE_LINKS`: vínculos manuais de reserva. Novos usuários se vinculam pelo app.
4. (Opcional) `WHATSAPP_ACCESS_MODE`: `open` (padrão) ou `entitlement` (exige assinatura ou cortesia).
5. (Opcional) `WHATSAPP_DAILY_MESSAGE_LIMIT`, `WHATSAPP_DAILY_TOOL_LIMIT` e `WHATSAPP_DAILY_DOCUMENT_LIMIT`: teto diário por usuário (padrão 100, 400 e 20; `0` desliga).
5. (Opcional) `STRIPE_WEBHOOK_SECRET_FILE`: segredo de assinatura do endpoint do webhook no Stripe (`whsec_...`), como secret do Portainer.
6. Forneça a service account com `FIREBASE_SERVICE_ACCOUNT_JSON` ou com um arquivo montado em `GOOGLE_APPLICATION_CREDENTIALS`.

Teste rápido:

```bash
curl -s http://financecontrol_whatsapp_api_dev:3000/health
curl -s -X POST http://financecontrol_whatsapp_api_dev:3000/internal/whatsapp/resumo \
  -H "x-api-key: $WHATSAPP_API_KEY" -H 'content-type: application/json' \
  -d '{"telefone":"+...","accountId":3}'
```

Para desenvolvimento local sem Firebase, rode `WHATSAPP_API_STORE=memory npm run dev`.

## Planejamento (resumos mensais)

As rotas `planejamento/*` não recalculam salário, quinzena, horas extras, INSS/IRRF nem regras percentuais: leem `users/{uid}/monthly_snapshots/{AAAA-MM}`, que o Dashboard grava depois de cada mudança (3 meses atrás até 12 à frente, `src/domain/monthlySnapshots.js`). Sem resumo, a resposta pede para abrir o app. Gastos variáveis futuros ainda não lançados são estimados pela média, e o texto diz isso.

## Rollback

- O vínculo pelo app depende das regras de `whatsapp_link_codes` e `whatsapp_links` em `firestore.rules`. Revertê-las desliga só a geração de códigos e a revogação pelo app; os vínculos já gravados continuam sendo lidos pela API.
- Fora isso, a API não altera nada do app web. Para desligar, basta parar o container. As ferramentas do n8n passam a falhar, e o agente cai na resposta padrão de erro.
- A API readonly atual continua intacta. `/despesas` tem o mesmo contrato, então é possível trocar de volta só mudando a URL no n8n.
- Lançamentos criados pela API podem ser encontrados por `source_channel == "future_integration"` e `created_by_id == "whatsapp-api"`. Exclusões são arquivamentos, reversíveis no app.

## Próximo passo: cadastro do WhatsApp

Quando o cadastro existir, troque `createPhoneResolver` por um resolvedor que lê o vínculo salvo pelo usuário. A interface é a mesma: `resolve({ telefone, accountId }) -> { uid }`. O vínculo precisa ficar fora de `finance_records`, porque o contrato proíbe telefone nos lançamentos.

## Quedas e chamadas simultaneas

- **Confirmar lancamento**: o recibo `whatsapp_{id}` e reservado como `processing`. Se o processo cair no meio,
  uma nova confirmacao responde `409 ACTION_IN_PROGRESS` por 2 minutos e depois retoma. O lancamento criado usa o
  id fixo `whatsapp_{id}`, entao a retomada nunca duplica; numa edicao ja gravada (mesmo `correlation_id`) a
  retomada reconhece e conclui.
- **Webhook do Stripe**: `billing_webhook_events/{id}` nasce `processing` e vira `done` no fim. Reenvio durante o
  processamento recebe `409 EVENT_IN_PROGRESS` (o Stripe tenta de novo); reserva parada ha mais de 2 minutos e
  assumida pelo proximo reenvio. Registros antigos sem `status` contam como concluidos.
- Teste contra o emulador: `npx firebase emulators:exec --only firestore "npx vitest run --config vitest.rules.config.js tests/firestore/whatsapp-api-concurrency-emulator.test.js"`.

## Cache de leituras

Lancamentos e referencias de cada usuario ficam em cache por 30 s (`READ_CACHE_TTL_MS`, `0` desliga). Uma
mensagem do WhatsApp chama varias ferramentas em sequencia; sem o cache cada uma lia todos os lancamentos no
Firestore (e a cota gratuita do plano Spark estourou em 09/11/2026). Escritas da propria API limpam o cache do
usuario; alteracoes feitas no Dashboard aparecem no WhatsApp em ate 30 s.

## Alertas automáticos (Etapa 3)

O n8n chama de hora em hora (com `x-api-key`):

- `POST /internal/notificacoes/pendentes` `{ limite? }` → `{ mensagens: [{ id, tipo, telefone, chatwoot_account_id, idioma, janela_aberta, texto, template }], resumo }`.
- `POST /internal/notificacoes/resultado` `{ id, status: "enviado" | "falhou", erro_codigo? }` — um por mensagem. `falhou` libera as chaves (o aviso volta no dia seguinte).
- `POST /internal/whatsapp/notificacoes/parar` `{ telefone, accountId }` — "parar alertas" no WhatsApp; revoga o consentimento (vale sem Premium) e devolve `resposta_usuario`.

Regras: só usuários com `notification_settings/{uid}.whatsapp_consent = granted`, vínculo ativo e acesso Premium; uma vez por dia, a partir de `send_hour` (fuso da conta) até 21h. Tipos: contas a vencer (hoje até hoje+1/3/7 dias), vencidas (até 7 dias atrás), orçamento 80%/100% do mês, resumo do mês anterior (dias 1 a 3; com plano salvo — orçamento total — e resumo mensal do Dashboard, ganha a linha "🎯 Plano: meta de sobra X, sobrou Y", só no texto, não no template). Cada aviso tem uma chave e nunca se repete (`notification_deliveries`, +120 dias). Nada de texto, valor ou telefone em claro fica gravado.

Janela de 24h: `mensagem/registrar` grava `last_inbound_at` no vínculo. Dentro de 23h30 vai `texto` (`template: null`). Fora dela só sai com template aprovado na Meta, configurado em `NOTIFICATION_TEMPLATES` (ou `_FILE`), por exemplo `{"due_soon":{"pt-BR":"fc_contas_a_vencer","es-ES":"fc_facturas_por_vencer"}}`; sem template o aviso fica para outro dia (`resumo.aguardando_template`). Parâmetros por tipo: `due_soon` [quantidade, total, primeiro vencimento dd/mm]; `overdue` [quantidade, total]; `budget` [categoria, percentual, usado, limite]; `monthly_summary` [mês, receitas, despesas, saldo].

## Comprovantes e faturas (imagem ou PDF)

O n8n lê o arquivo com IA e usa duas rotas:

- `documento/autorizar`: chamada antes de mandar o arquivo para a IA. Exige Premium (como as demais) e conta no teto diário `WHATSAPP_DAILY_DOCUMENT_LIMIT`. Responde `{ permitido: true }` ou `{ permitido: false, mensagem }`.
- `acoes/preparar` com `acao: "importar_fatura"`: recebe os itens lidos da fatura (`cartao`, `vencimento`, `total`, `itens[{descricao, valor, data, parcela, categoria}]`, `modo` `itens` ou `total`) e devolve o resumo (`resposta_usuario`) aguardando "sim". Nada é gravado antes de `acoes/confirmar`. Pagamento da fatura anterior e créditos/estornos não viram lançamento; a mesma fatura enviada de novo responde `409 INVOICE_ALREADY_IMPORTED`. Compras que o usuário já lançou (mesmo valor e data a até 3 dias, já no vencimento da fatura, ou parcela da mesma competência) ficam de fora e aparecem no resumo; se não sobrar nada, responde `status: "nada_a_lancar"`. Linhas `tipo: "financiamento"` (Pix no crédito, saque) lançam só os `encargos`; o resumo confere o total (dinheiro movido e pagamentos antecipados). Compra parcelada (`parcela` "3/10" ou "LOJA 03/10" na descrição) entra como série (`parent_id`, `installment_no`, `total_installments`, `is_installment`) e as parcelas seguintes são lançadas uma por mês depois do vencimento, até a última (ids `fatura_<chave>_<item>_<n>`); parcela futura que já existe no app (mesmo valor, parcela, mesmo mês) não é repetida, então a fatura do mês seguinte só reconhece a parcela.
- `acoes/preparar` com `acao: "desfazer_fatura"`: acha a última importação de fatura ainda ativa e devolve o resumo (`resposta_usuario`); após o "sim", `acoes/confirmar` arquiva esses lançamentos (incluindo as parcelas futuras que a importação criou). Sem importação: `status: "nada_a_desfazer"`.

Comprovantes avulsos viram um cadastro normal (`registrar_despesa`/`registrar_receita`) feito pelo agente. O conteúdo dos arquivos não é gravado em log.
