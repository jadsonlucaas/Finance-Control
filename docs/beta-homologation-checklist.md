# Homologação técnica do beta (go / no-go)

Etapa 7, item 6. Lista para conferir **antes de convidar os primeiros testadores** e de novo antes de cada nova leva de convites. Cada linha precisa de um "ok" com data. Um item de bloqueio em vermelho = não abre.

## 1. Código e testes (bloqueio)

- [ ] CI verde na `main` (Quality gates, testes de regras, imagem da whatsapp-api).
- [ ] `npm test` e `npx vitest run` em `services/whatsapp-api` verdes no commit que está no ar.
- [ ] Testes de regras com emulador verdes, exceto as falhas antigas conhecidas (`account-onboarding-rules`, testes que precisam de `firebase-admin` na raiz).
- [ ] Contas independentes: parte automática verde e parte manual de `beta-test-accounts.md` feita nos últimos 7 dias.

## 2. O que está no ar bate com o repositório (bloqueio)

- [ ] Vercel: o deploy de Production é o último commit da `main`; `VITE_APP_CHANNEL=beta` e o selo "Beta" aparece no topo.
- [ ] whatsapp-api: `GET /internal/health` devolve `canal: "beta"` e `banco: ok` (o Monitor FC mostra no e-mail quando falha).
- [ ] Firestore: regras publicadas = `firestore.rules` da `main` (comparar o texto; anotar a versão anterior como rollback).
- [ ] n8n: principal, tool-api, billing, Feedback do beta, Alertas FC, Monitor FC e Alerta Chatwoot **publicados**; as versões ativas anotadas na memória do projeto.

## 3. Segurança e dados (bloqueio)

- [ ] Stripe em **modo teste** e o app do beta sem checkout (só convite). Nenhuma cobrança real possível.
- [ ] Contas da equipe marcadas como **Teste interno**.
- [ ] Domínios autorizados no Firebase Auth: só `app.financecontrol.tech` e os locais (nada de preview da Vercel).
- [ ] Backup diário do Firestore (14 dias) e PITR (7 dias) ativos; último ensaio de restauração com menos de 3 meses.
- [ ] Execuções do n8n sem dados pessoais salvos em caso de sucesso (`saveDataSuccessExecution: none`) e limpeza de 168 h.
- [ ] Termos e Política de Privacidade atuais aceitos no cadastro; exclusão de conta funcionando (passo 9 do roteiro).
- [ ] Nenhum segredo em YAML de stack nem no repositório (secrets do Portainer e variáveis da Vercel).

## 4. Monitoramento (bloqueio)

- [ ] E-mail de teste do "Alertas Finance Control" recebido.
- [ ] Monitor FC rodando a cada 5 min (última execução verde).
- [ ] Alerta Chatwoot sem resposta publicado.
- [ ] Stripe → "Webhook failures" por e-mail ligado.
- [ ] Orçamento GCP (R$ 25, avisos 50/90/100%) ativo.
- [ ] Feedback do beta chegando por e-mail (passo 7 do roteiro).

## 5. Capacidade e custo (atenção, não bloqueia)

- [ ] Limite diário de mensagens do WhatsApp por conta definido na stack.
- [ ] Rate limit ativo (testado em 09/11).
- [ ] Tamanho da primeira leva: até 20 contas. Métricas de custo do Firestore conferidas depois de 7 dias.

## 6. Pendências conhecidas (aceitas para o beta)

- WhatsApp +55 e templates da Meta: aguardando chip e liberação. Testadores no Brasil usam só o app até lá, ou entram pelo número de teste.
- Stripe produção e impostos: aguardando o contador. Ninguém paga durante o beta.
- Supabase da memória do agente pausado: o agente usa memória em RAM.

## Decisão

| Data | Leva | Quem decidiu | Go / No-go | Observações |
| --- | --- | --- | --- | --- |
| | | | | |
