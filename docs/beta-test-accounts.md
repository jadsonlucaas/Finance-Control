# Testes com contas independentes

Etapa 7, item 3. Antes de abrir o beta e depois de cada mudança grande, o fluxo é testado com **contas separadas**, cada uma com país, moeda, plano e número próprios. O objetivo é pegar dado vazando de uma conta para outra, moeda ou idioma errado e plano liberando ou bloqueando o que não deve.

## Parte automática (roda no CI)

`tests/services/whatsappApi/betaAccounts.test.js` monta quatro contas na mesma API:

| Conta | País / moeda | Plano | O que o teste confere |
| --- | --- | --- | --- |
| `br` | BR, R$ | Gratuito | WhatsApp bloqueado (`WHATSAPP_ACCESS_REQUIRED`), mas o feedback passa |
| `es` | ES, € | Premium cortesia | Vê só os próprios lançamentos, em €, idioma es-ES, fuso Madrid |
| `conv` | sem cadastro de país | Convite beta (30 dias) | Antes do convite bloqueado; depois liberado; após o prazo bloqueado de novo |
| `interno` | BR | Cortesia + **Teste interno** | Fica fora das métricas do beta |

Os testes de regras (`tests/firestore/*-rules.test.js`) já cobrem o isolamento no Firestore: uma conta não lê nem grava dados da outra, inclusive `feedback`, `beta_members` e `account_tags`.

## Parte manual (no beta, antes de convidar gente de fora)

Use contas marcadas como **Teste interno** no painel admin. Anote data e resultado no fim deste arquivo.

| # | Conta | Passos | Esperado |
| --- | --- | --- | --- |
| 1 | Nova conta BR (e-mail novo, celular +55) | Cadastrar, aceitar termos, escolher Gratuito, criar uma saída | Valores em R$, textos em português, saída aparece no Início |
| 2 | Mesma conta | Abrir Premium | No beta aparece só "Grátis no beta / Liberado por convite", sem checkout |
| 3 | Mesma conta | Abrir o link de convite (`?convite=BETA-...`) | "Convite aceito", Premium até a data mostrada; painel admin mostra o uso |
| 4 | Conta ES (`test@gmail.com`, +34) | WhatsApp: "resumo do mês", "gastei 12 en café" | Resposta em espanhol e €; lançamento aparece no app em € |
| 5 | Conta BR do passo 1 | Ver Início e Saídas | Não aparece nada da conta ES |
| 6 | Conta Gratuito sem convite (`teste.dominio@gmail.com`) | Mandar "oi" no WhatsApp | Mensagem de que o assistente é do Premium, sem dados |
| 7 | Qualquer conta | Menu → Enviar feedback | E-mail "Feedback do beta" chega em até 5 min; aparece no painel admin |
| 8 | Admin | Métricas do beta → Calcular | Contas de teste interno fora; a conta do passo 1 conta como nova e "entrou por convite" |
| 9 | Conta do passo 1 | Configurações → Excluir conta | Conta some; convite continua com o uso contado; métricas não a mostram mais |

**Bloqueado por enquanto**: WhatsApp com número +55 (aguarda o chip e a liberação da Meta). O passo 4 usa o +34 de teste.

## Registro

| Data | Quem | Passos | Resultado |
| --- | --- | --- | --- |
| | | | |
