import { describe, expect, it, vi } from 'vitest';
import { createFeedbackModel, renderFeedback } from '../../src/ui/feedback/feedbackUi.js';
import { renderFeedbackAdmin } from '../../src/ui/admin/feedbackAdminUi.js';
import { validateFeedback } from '../../src/services/feedback.js';

function harness(send = async () => ({ id: 'f1' })) {
  const renders = [];
  let form = {};
  const service = { send: vi.fn(send) };
  const model = createFeedbackModel({ service, render: (state) => renders.push(state), readForm: () => form });
  return { model, service, last: () => renders.at(-1), type: (value) => { form = value; } };
}

describe('feedback do beta: formulário', () => {
  it('valida tipo e tamanho da mensagem', () => {
    expect(validateFeedback({ kind: 'problema', message: '  ok?  ' }).ok).toBe(true);
    expect(validateFeedback({ kind: 'x', message: 'abcd' }).error).toBe('Escolha o tipo do feedback.');
    expect(validateFeedback({ kind: 'duvida', message: 'a' }).ok).toBe(false);
    expect(validateFeedback({ kind: 'duvida', message: 'a'.repeat(2001) }).ok).toBe(false);
  });

  it('abre com Problema marcado, envia e mostra o agradecimento', async () => {
    const { model, service, last, type } = harness();
    model.open();
    expect(renderFeedback(last())).toContain('value="problema" data-feedback-field="kind" checked');
    type({ kind: 'sugestao', message: 'Queria exportar para Excel' });
    await model.send();
    expect(service.send).toHaveBeenCalledWith({ kind: 'sugestao', message: 'Queria exportar para Excel' });
    expect(last()).toMatchObject({ sent: true, pending: false });
    expect(renderFeedback(last())).toContain('Feedback enviado');
  });

  it('não envia texto curto e mostra erro amigável quando falha', async () => {
    const short = harness();
    short.model.open();
    short.type({ kind: 'problema', message: 'a' });
    await short.model.send();
    expect(short.service.send).not.toHaveBeenCalled();
    expect(short.last().error).toMatch(/pelo menos 3/);

    const failing = harness(async () => { throw new Error('offline'); });
    failing.model.open();
    failing.type({ kind: 'problema', message: 'travou ao salvar' });
    await failing.model.send();
    expect(failing.last()).toMatchObject({ sent: false, message: 'travou ao salvar', error: expect.stringMatching(/Tente de novo/) });
  });
});

describe('feedback do beta: painel admin', () => {
  const items = [
    { id: 'a', kind: 'problema', message: '<script>x</script>', status: 'novo', source: 'whatsapp', uid: 'u1', created_at: '2026-12-01T12:00:00Z' },
    { id: 'b', kind: 'sugestao', message: 'resolvido já', status: 'resolvido', source: 'app', email: 'b@x.test', page: '#/orcamentos', created_at: '2026-12-01T10:00:00Z' }
  ];

  it('mostra só os em aberto por padrão e escapa o texto', () => {
    const html = renderFeedbackAdmin({ items });
    expect(html).toContain('1 em aberto');
    expect(html).toContain('data-feedback-row="a"');
    expect(html).not.toContain('data-feedback-row="b"');
    expect(html).toContain('&lt;script&gt;');
    expect(html).toContain('WhatsApp');
  });

  it('filtra resolvidos e todos', () => {
    expect(renderFeedbackAdmin({ items, filter: 'resolvido' })).toContain('data-feedback-row="b"');
    const all = renderFeedbackAdmin({ items, filter: 'todos' });
    expect(all).toContain('data-feedback-row="a"');
    expect(all).toContain('#/orcamentos');
    expect(renderFeedbackAdmin({ items: [] })).toContain('Nenhum feedback aqui.');
  });
});

describe('métricas do beta: painel admin', async () => {
  const { renderBetaMetrics } = await import('../../src/ui/admin/betaMetricsUi.js');
  const metrics = {
    gerado_em: '2026-12-10T12:00:00.000Z',
    contas: { total: 3, fora_das_metricas: 2, novas_7d: 2, novas_30d: 3, beta: 1 },
    funil: [{ etapa: 'Cadastro', contas: 3, pct: 100 }, { etapa: 'WhatsApp vinculado', contas: 1, pct: 33 }],
    uso: { app_ativos_7d: 1, app_ativos_30d: 2, whatsapp_ativos_7d: 1, whatsapp_ativos_30d: 2, mensagens_7d: 4, mensagens_30d: 7, lancamentos_total: 3 },
    contas_lista: [{ uid: 'ana', email: '<ana>@x.test', beta: true, criado_em: '2026-12-05T00:00:00Z', ultimo_acesso_app: '', ultimo_whatsapp: '2026-12-09', whatsapp_vinculado: true, lancamentos: 2, mensagens_30d: 5 }]
  };

  it('antes de calcular mostra só o botão; depois, números, funil e tabela', () => {
    expect(renderBetaMetrics({})).toContain('Calcular métricas');
    const html = renderBetaMetrics({ metrics });
    expect(html).toContain('Contas no beta');
    expect(html).toContain('width:33%');
    expect(html).toContain('&lt;ana&gt;@x.test');
    expect(html).toContain('09/12/2026');
    expect(html).toContain('2 contas fora');
  });
});
