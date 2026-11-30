# Operação do beta: deploy, monitoramento e rollback

Etapa 7, item 7. Ponto de entrada único para o dia a dia do beta. Os detalhes ficam nos runbooks já existentes:

- `restore-rollback-runbook.md`: como voltar cada peça e como restaurar dados;
- `outage-runbook.md`: o que o usuário vê quando cada peça cai e o que fazer;
- `beta-environments.md`: o que é beta e o que é desenvolvimento.

## Deploy (sempre nesta ordem)

1. **PR** com testes verdes no CI. Nada vai para o beta sem merge na `main`.
2. **Regras do Firestore** (se mudaram): publicar o `firestore.rules` da `main` no console **antes** do merge quando o código novo depende delas. Anotar a versão anterior.
3. **Merge** na `main`.
   - **Dashboard**: a Vercel publica sozinha em 1 a 2 minutos. Conferir o selo "Beta" e abrir o app.
   - **whatsapp-api**: o GitHub Actions gera `:latest` e `:sha-<commit>`. Depois, no Portainer → stack `financecontrol_whatsapp_api_dev` → **Update the stack** com **Re-pull**. Leva cerca de 1 minuto.
4. **n8n** (se mudou): o rascunho é testado com pin data e só publicado depois do Re-pull da API. Anotar a versão publicada e a de rollback na memória do projeto.
5. **Conferir**: health devolve `canal: beta`; mandar "oi" no WhatsApp; abrir o app com uma conta de teste interno.
6. **Avisar**: se a mudança é visível, mandar uma linha aos testadores (WhatsApp ou e-mail).

Janela recomendada: dias úteis, das 9h às 17h de Manaus, longe do horário de pico do WhatsApp (8h e 12h).

## Monitoramento

| Sinal | Onde chega | Quando olhar |
| --- | --- | --- |
| Falha em qualquer workflow FC | E-mail "Alertas Finance Control" | Na hora |
| API ou Firestore fora (2 falhas seguidas de 5 min) e a volta | E-mail do Monitor FC | Na hora |
| Mensagem no Chatwoot sem resposta (3 min a 6 h) | E-mail do Alerta Chatwoot | Na hora |
| Webhook do Stripe falhando | E-mail do Stripe | Na hora |
| Custo do Google Cloud (50/90/100% de R$ 25) | E-mail do orçamento GCP | Na hora |
| Feedback dos testadores | E-mail "Feedback do beta" + painel admin | Todo dia |
| Ativação e uso | Painel **Métricas do beta** | Toda segunda-feira |
| Erros do app | Console do navegador / Sentry quando `VITE_SENTRY_DSN` existir | Quando houver relato |

Sem alerta automático: n8n inteiro fora e servidor (VPS) fora. Sintoma: nenhum e-mail do monitor **e** WhatsApp mudo. Conferir no Portainer.

## Rollback rápido

| Peça | Como | Tempo |
| --- | --- | --- |
| Dashboard | Vercel → Deployments → anterior → Instant Rollback | 1 min |
| whatsapp-api | Stack com `:sha-<commit anterior>` → Update com Re-pull | 2 min |
| n8n | Workflow → histórico → publicar a versão de rollback anotada | 1 min |
| Regras | Console → Regras → histórico → versão anterior → Publicar | 1 min |
| Convite com problema | Painel admin → Convites do beta → Desativar | imediato |
| Dados | PITR/backup num banco novo (ver `restore-rollback-runbook.md`) | 30–60 min |

Cada peça volta sozinha. Volte só o que mudou e anote o horário.

## Incidente com testador

1. Responder em até 1 dia útil pelo canal em que a pessoa escreveu e marcar o feedback como "em análise" no painel.
2. Se envolver dado errado ou de outra pessoa: tratar como **bloqueio**. Pausar novos convites (desativar os ativos), investigar, corrigir e só então reativar.
3. Registrar no fim deste arquivo: data, o que aconteceu, o que foi feito.

## Rotina semanal (segunda-feira)

- Métricas do beta: novas contas, ativação, uso do WhatsApp.
- Feedback: nada em "novo" com mais de 7 dias.
- Uso do Firestore e custo do GCP.
- Convites: desativar os vencidos ou esquecidos.

## Registro de incidentes

| Data | O que aconteceu | O que foi feito |
| --- | --- | --- |
| | | |
