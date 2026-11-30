# Suporte e feedback do beta

Etapa 7, item 4.

## Por onde chega

| Canal | Como | Grava |
| --- | --- | --- |
| App | Menu da conta → **Enviar feedback**, ou clique no selo **Beta** do topo | `feedback/{id}` direto pelo Firestore (regras), `source: "app"`, com página, idioma, canal e navegador |
| WhatsApp | A pessoa escreve algo como "suporte: ..." ou "tenho uma sugestão ..."; o agente chama a ferramenta `enviar_feedback` → tool-api → `POST /internal/whatsapp/feedback {telefone, mensagem, tipo?}` | `feedback/{id}` pela whatsapp-api, `source: "whatsapp"`. Vale para qualquer conta vinculada, mesmo sem Premium |

Tipos: `problema`, `sugestao`, `duvida`, `elogio`. Pelo WhatsApp, palavras como "erro", "bug" e "ideia" são convertidas, e o padrão é `problema`.

## Aviso por e-mail

Todo feedback nasce com `notified: false`. O workflow n8n **Feedback do beta** roda a cada 5 minutos e faz `POST /internal/feedback/pendentes` com a chave da API. A rota devolve os novos (sem telefone, com a mensagem cortada em 500 caracteres) e já marca `notified: true`. Quando há itens, sai um e-mail para o admin pela credencial SMTP de alertas.

## Acompanhamento

Configurações → **Feedback dos testadores** (só admin): lista os 50 mais recentes, filtra por "Em aberto", "Resolvidos" ou "Todos" e muda o andamento (`novo` → `em_andamento` → `resolvido`).

## Privacidade

- O usuário lê só o que ele mesmo enviou. O admin ativo lê tudo. Ninguém apaga pelo cliente.
- A exclusão de conta apaga o feedback da conta, e a exportação de dados inclui esse feedback (`feedback`).
