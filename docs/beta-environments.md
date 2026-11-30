# Ambientes: beta e desenvolvimento

Etapa 7 da checklist (Preparação para o beta). Decisão de 30/11/2026: **o ambiente que já está no ar passa a ser o beta**. O desenvolvimento não usa mais esse ambiente para testar código novo. Ele roda nos emuladores locais e, quando precisar de nuvem, no projeto Firebase de staging.

Uma segunda stack completa (outra whatsapp-api, outro fluxo n8n, outra caixa no Chatwoot e outro número de WhatsApp) fica para quando houver um número só para desenvolvimento.

## Matriz

| Peça | Beta (testadores) | Desenvolvimento |
| --- | --- | --- |
| Dashboard | `https://app.financecontrol.tech` (Vercel, ambiente Production) | `npm run dev` com emuladores (`VITE_FINANCE_ENV=local-e2e`) |
| Selo no topo | "Beta" (`VITE_APP_CHANNEL=beta`) | "Dev" (automático em `local-e2e` e `staging`) |
| Firebase | `finance-control-cce4f` (Blaze, backup diário 14 dias + PITR 7 dias) | Emuladores `demo-*`; nuvem só em `finance-control-staging-260919` |
| whatsapp-api | Stack Portainer `financecontrol_whatsapp_api_dev`, `APP_CHANNEL=beta` (o nome da stack ficou por histórico) | `WHATSAPP_API_STORE=memory` (canal `dev` automático) ou staging com `APP_CHANNEL=dev` |
| n8n | Fluxo principal, tool-api, billing, alertas e monitores publicados | Rascunho no editor, testado com pin data; nada é publicado sem ok |
| Chatwoot | Caixa WhatsApp atual (número de teste +34) | Sem caixa própria (pendente: número de dev) |
| Stripe | Modo **teste** (sem cobrança real) | Modo teste, com `stripe listen` local quando preciso |
| Contas de teste da equipe | Marcadas como **Teste interno** no painel admin | Contas sintéticas nos emuladores |

## Travas que evitam mistura

1. **Dashboard sem fallback**: `src/services/firebase.js` exige `VITE_FINANCE_ENV`. `local-e2e` só aceita projeto `demo-*` com emuladores, e `staging` só aceita `finance-control-staging-260919`. Um build sem ambiente não abre.
2. **whatsapp-api com canal** (`services/whatsapp-api/src/channel.js`):
   - `APP_CHANNEL` aceita `beta`, `dev` ou `producao`. Vazio vale `beta`, ou `dev` quando o banco é em memória.
   - `dev` apontando para o Firebase do beta **não sobe**. O projeto é lido de `FIREBASE_PROJECT_ID` ou do `project_id` da service account.
   - `beta` e `producao` não sobem com banco em memória.
   - `GET /internal/health` devolve `canal`, então o monitor do n8n mostra qual ambiente respondeu.
3. **Contas internas fora das métricas**: a coleção `account_tags/{uid}` (`internal_test: true`) só é lida e gravada por admin ativo. O botão **Teste interno** no painel de usuários marca e desmarca.
4. **Previews da Vercel**: usam o mesmo Firebase do beta, mas o domínio de preview **não** está autorizado no Firebase Auth, então ninguém entra por lá. Não autorize domínios de preview.

## Credenciais por ambiente

Os segredos ficam só no Portainer (secrets) e na Vercel (variáveis). Nunca ficam no repositório nem em prints.

- **Beta**: os secrets que a stack da whatsapp-api usa hoje (chave da API, service account do Firebase do beta, webhook e chave restrita do Stripe **teste**) e as credenciais do n8n.
- **Dev**: nenhuma credencial do beta. Emuladores não precisam de chave. Se um dia houver uma stack de dev, ela usa uma service account do projeto de staging e uma chave de API própria. A trava do item 2 derruba a API se a service account do beta for usada nela.
- Antes de qualquer print do Portainer, da Vercel, do Stripe ou do n8n, oculte tokens e segredos.

## Regras de trabalho

- Código novo é testado nos emuladores (`npm test`, `npm run test:rules` com emulador, E2E local) antes do PR. O beta recebe só o que foi mergeado.
- Mudança no n8n: editar o rascunho, testar com pin data e publicar só com ok. A versão anterior fica anotada para rollback.
- Regras do Firestore: o arquivo do repo é publicado no console com ok, e a versão anterior fica anotada como rollback.
- Testes manuais no beta usam as contas **Teste interno**. Dados reais de testadores não são copiados para o desenvolvimento.

## O que configurar (uma vez)

| Onde | O quê |
| --- | --- |
| Vercel → projeto `finance-control` → Settings → Environment Variables (Production) | `VITE_APP_CHANNEL=beta`, depois Redeploy |
| Portainer → stack `financecontrol_whatsapp_api_dev` | `APP_CHANNEL: beta` no `environment` (opcional, é o padrão) e Update com Re-pull |
| Firestore → Regras | Publicar `firestore.rules` com a coleção `account_tags` |
| App → Configurações → Usuários do sistema | Marcar as contas da equipe como **Teste interno** |
