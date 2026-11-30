# Métricas do beta

Etapa 7, item 5. Painel **Métricas do beta** no topo da área admin (Configurações → Usuários do sistema). Os números são calculados pela whatsapp-api sob demanda (botão **Calcular métricas**), sem coleção nova e sem rastreamento extra no app.

## De onde vem cada número

| Métrica | Fonte |
| --- | --- |
| Contas no beta | `users` ativas, sem `account_tags/{uid}.internal_test` |
| Entraram por convite | `beta_members/{uid}` |
| Primeiro lançamento | pelo menos 1 documento em `saida`/`entrada` da conta (contagem `count()`) |
| WhatsApp vinculado | `whatsapp_links` ativos |
| Usou o WhatsApp (30 dias) / Mensagens | `users/{uid}/usage/{AAAA-MM}.by_day.{DD}.messages` (mês atual e anterior) |
| Ativos no app | `users/{uid}.last_login_at`, atualizado a cada abertura do app |

## Acesso

- Rota: `POST /internal/billing` com `acao: "metricas_beta"` (o relay de billing do n8n repassa sem mudança).
- Exige token do Firebase de um admin (claim `admin` ou perfil `admin`/`owner` ativo). Outros recebem `403 ADMIN_REQUIRED`.
- Limite de 10 chamadas por minuto (mesmo balde das notificações).
- Custo: cerca de 3 leituras por conta por cálculo. Com o beta pequeno, é irrelevante; nada roda em segundo plano.

## Limites conhecidos

- Não guarda histórico: cada cálculo é uma foto do momento. Se precisar de série semanal, anote os números ou crie um registro diário depois do beta.
- A lista por conta mostra no máximo 300 contas.
