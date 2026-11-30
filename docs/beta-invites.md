# Convites do beta

Etapa 7, item 2: acesso controlado ao Premium, **sem cobrança real**.

## Como funciona

1. O admin abre **Configurações → Convites do beta**, preenche descrição, número de usos (1 a 100), dias de Premium (1 a 365, padrão 60) e por quantos dias o convite vale (padrão 30). Depois clica em **Criar convite**.
2. O código tem o formato `BETA-XXXX-XXXX`, sem 0, O, 1 e I. **Copiar link** gera `https://app.financecontrol.tech/?convite=BETA-XXXX-XXXX`.
3. Quem abre o link cria a conta ou entra. A escolha de plano abre com o código já preenchido, e a pessoa clica em **Usar convite**. O código também pode ser digitado à mão.
4. O servidor (`whatsapp-api`, ação `convite_beta` no endpoint de cobrança, repassado sem mudança pelo relay `finance-control-billing` do n8n) confere o token e o convite. Numa transação ele grava três coisas:
   - `whatsapp_comp_access/{uid}`: cortesia com `expires_at` (Premium no app e no WhatsApp até a data);
   - `beta_members/{uid}`: o convite usado e a validade;
   - `beta_invites/{código}.uses + 1`.
5. Depois de `expires_at`, a conta volta sozinha ao Gratuito. A regra vale no app (`evaluateWhatsAppAccess`), na API (`evaluateAccess`) e nas regras do Firestore (`hasPremiumAccess`). Não há job de limpeza.

## Regras

- Cada conta usa um convite só (`INVITE_ALREADY_REDEEMED`).
- Quem já é Premium, seja por assinatura em dia ou por cortesia sem prazo, recebe `ALREADY_PREMIUM`.
- Convite desativado, vencido ou esgotado é recusado. Desativar não tira o Premium de quem já entrou. Para isso, revogue a cortesia no painel de usuários.
- Só admin ativo lê, cria e desativa convites, e não consegue mexer em `uses`. O resgate é feito só pelo servidor.

## Stripe no beta

Com `VITE_APP_CHANNEL=beta`, a escolha de plano mostra **só o convite**: o Stripe está em modo teste e não aceita cartão real. Para testar a cobrança internamente, abra o app com `?checkout=teste`. O botão "Testar 7 dias grátis" volta nesta sessão do navegador.
