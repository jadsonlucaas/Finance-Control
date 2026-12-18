import { formatCompactCurrency, formatCurrency } from '../../core/formatters.js';
import { formatCompetenceLabel, getLocale, translateText } from '../../core/i18n.js';
import { formatMinutesToClock } from '../../domain/workSession.js';
import {
  OVERTIME_OTHER_BAND,
  OVERTIME_PERCENT_BANDS,
  buildOvertimeMonthlyChart,
  listOvertimePeople
} from '../../application/readModels/overtimeMonthlyChartReadModel.js';

// Cartao "Horas extras x valor recebido" da tela Controle de Horas.
// Barras empilhadas = valor recebido no mes do pagamento, separado por faixa (60%, 110%, 150%)
// e DSR por cima; linha = horas extras.

// Faixas mais altas ficam mais escuras (escala sequencial do verde de sucesso).
const BAND_ALPHA = { 60: 0.22, 110: 0.5, 150: 0.9, [OVERTIME_OTHER_BAND]: 0.12 };

function bandLabel(band) {
  return band === OVERTIME_OTHER_BAND ? translateText('H.E. outros %') : `H.E. ${band}%`;
}

function visibleBands(model) {
  // 60/110/150 sempre aparecem (ajuda a ler o grafico); "outros" so quando existe.
  return [...OVERTIME_PERCENT_BANDS, OVERTIME_OTHER_BAND]
    .filter((band) => band !== OVERTIME_OTHER_BAND || model.totals.bands?.[band]?.minutes > 0 || model.totals.bands?.[band]?.amount > 0);
}

let chartInstance = null;
let selectedPerson = '';

function byId(target, id) {
  return target.document?.getElementById(id) || null;
}

function escapeHtml(value = '') {
  return String(value).replace(/[&<>"']/g, (char) => ({
    '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;'
  })[char]);
}

function themeRgb(target, variable, fallback) {
  try {
    const value = target.getComputedStyle?.(target.document.documentElement)?.getPropertyValue(variable)?.trim();
    return value || fallback;
  } catch {
    return fallback;
  }
}

function rgba(rgb, alpha = 1) {
  return `rgba(${rgb.split(/\s+/).join(', ')}, ${alpha})`;
}

function shortCompetence(competence = '') {
  return formatCompetenceLabel(competence).replace(/\/20(\d{2})$/, '/$1');
}

function formatHours(minutes = 0) {
  return formatMinutesToClock(Math.max(0, Math.round(minutes)));
}

// Horas em decimal (centesimal), como no holerite: 11:30 -> 11,50 h.
export function formatDecimalHours(minutes = 0, locale = getLocale()) {
  const hours = Math.max(0, Math.round(minutes)) / 60;
  return `${new Intl.NumberFormat(locale || 'pt-BR', { minimumFractionDigits: 2, maximumFractionDigits: 2 }).format(hours)} h`;
}

function formatHoursBoth(minutes = 0) {
  return `${formatHours(minutes)} (${formatDecimalHours(minutes)})`;
}

function getRecords(target) {
  return Array.isArray(target.allRecords) ? target.allRecords : [];
}

function getEndCompetence(target) {
  return byId(target, 'controle-horas-competencia')?.value || target.thisMonth || '';
}

function calculateDsrFrom(target) {
  // A funcao do app ja usa o calendario do mes trabalhado (mes anterior) e os feriados cadastrados.
  if (typeof target.calcularDSRHoraExtra !== 'function') return undefined;
  return ({ person, paidCompetence, totalHoraExtra }) =>
    Number(target.calcularDSRHoraExtra({ person, competencia: paidCompetence, totalHoraExtra })?.dsr || 0);
}

function destroyChart() {
  if (chartInstance) {
    chartInstance.destroy();
    chartInstance = null;
  }
}

function syncPersonSelect(target, people = []) {
  const wrap = byId(target, 'overtime-chart-person-wrap');
  const select = byId(target, 'overtime-chart-person');
  if (!wrap || !select) return;
  if (selectedPerson && !people.includes(selectedPerson)) selectedPerson = '';
  wrap.classList.toggle('hidden', people.length < 2);
  select.innerHTML = [`<option value="">${escapeHtml(translateText('Todas as pessoas'))}</option>`]
    .concat(people.map((person) => `<option value="${escapeHtml(person)}"${person === selectedPerson ? ' selected' : ''}>${escapeHtml(person)}</option>`))
    .join('');
  select.value = selectedPerson;
  if (!select.dataset.overtimeChartBound) {
    select.dataset.overtimeChartBound = 'true';
    select.addEventListener('change', () => {
      selectedPerson = select.value;
      renderOvertimeMonthlyChart(target);
    });
  }
}

function renderTotals(target, model) {
  const wrap = byId(target, 'overtime-chart-totals');
  if (!wrap) return;
  if (!model.hasData) {
    wrap.innerHTML = '';
    return;
  }
  const items = [
    ['Horas extras', formatHoursBoth(model.totals.minutes), 'text-accent'],
    ['H.E. recebida', formatCurrency(model.totals.overtimeAmount), 'text-success'],
    ['DSR', formatCurrency(model.totals.dsrAmount), 'text-success'],
    ['Recebido por hora', formatCurrency(model.totals.averagePerHour), 'text-textPrimary']
  ];
  const cards = items.map(([label, value, tone]) =>
    `<div class="overtime-chart-total"><p class="text-xs text-textSecondary">${escapeHtml(translateText(label))}</p><p class="text-sm ${tone}">${escapeHtml(value)}</p></div>`
  ).join('');
  const bands = visibleBands(model).map((band) => {
    const data = model.totals.bands?.[band] || { minutes: 0, amount: 0 };
    return `<div class="overtime-chart-band" data-band="${escapeHtml(band)}"><span class="overtime-chart-band-dot" style="--band-alpha:${BAND_ALPHA[band]}"></span><span class="text-xs text-textSecondary">${escapeHtml(bandLabel(band))}</span><span class="text-xs text-textPrimary">${escapeHtml(formatHoursBoth(data.minutes))} · ${escapeHtml(formatCurrency(data.amount))}</span></div>`;
  }).join('');
  wrap.innerHTML = `${cards}<div class="overtime-chart-bands col-span-2 sm:col-span-4">${bands}</div>`;
}

function buildChartConfig(target, model) {
  const success = themeRgb(target, '--color-success', '14 128 82');
  const accent = themeRgb(target, '--color-accent', '8 112 150');
  const textSecondary = themeRgb(target, '--theme-text-secondary', '#64748b');
  const textSecondaryRgb = themeRgb(target, '--color-text-secondary', '100 116 139');
  const workedPrefix = translateText('trab.');
  // No celular so cabe o mes do pagamento; o mes trabalhado aparece no toque (tooltip) e no subtitulo.
  const compact = Number(target.innerWidth || 1024) < 640;
  const labels = model.rows.map((row) => compact
    ? shortCompetence(row.paidCompetence)
    : [shortCompetence(row.paidCompetence), `${workedPrefix} ${shortCompetence(row.workedCompetence)}`]);

  return {
    type: 'bar',
    data: {
      labels,
      datasets: [
        ...visibleBands(model).map((band) => ({
          type: 'bar',
          label: bandLabel(band),
          bandKey: band,
          data: model.rows.map((row) => row.bands?.[band]?.amount || 0),
          backgroundColor: rgba(success, BAND_ALPHA[band]),
          borderColor: rgba(success, 0.9),
          borderWidth: 1,
          borderRadius: 4,
          stack: 'valor',
          yAxisID: 'y',
          order: 2
        })),
        {
          type: 'bar',
          label: 'DSR',
          data: model.rows.map((row) => row.dsrAmount),
          backgroundColor: rgba(textSecondaryRgb, 0.28),
          borderColor: rgba(textSecondaryRgb, 0.6),
          borderWidth: 1,
          borderRadius: 4,
          stack: 'valor',
          yAxisID: 'y',
          order: 2
        },
        {
          type: 'line',
          label: 'Horas extras',
          data: model.rows.map((row) => row.hours),
          borderColor: rgba(accent, 1),
          backgroundColor: rgba(accent, 1),
          borderWidth: 2.5,
          tension: model.rows.length > 1 ? 0.25 : 0,
          pointRadius: 4,
          pointHoverRadius: 5,
          yAxisID: 'yHours',
          order: 1
        }
      ]
    },
    options: {
      responsive: true,
      maintainAspectRatio: false,
      animation: false,
      interaction: { mode: 'index', intersect: false },
      plugins: {
        legend: {
          labels: { color: textSecondary, font: { size: 11 }, usePointStyle: true, pointStyle: 'circle', boxWidth: 8, boxHeight: 8, padding: 12 }
        },
        tooltip: {
          filter: (item) => item.dataset.yAxisID === 'yHours' || item.dataset.label === 'DSR' || Number(item.parsed.y) > 0,
          callbacks: {
            title: (items) => {
              const row = model.rows[items[0]?.dataIndex];
              if (!row) return '';
              return [
                `${translateText('Pago em')} ${formatCompetenceLabel(row.paidCompetence)}`,
                `${translateText('Trabalhado em')} ${formatCompetenceLabel(row.workedCompetence)}`
              ];
            },
            label: (context) => {
              const row = model.rows[context.dataIndex];
              if (context.dataset.yAxisID === 'yHours') return ` ${context.dataset.label}: ${formatHoursBoth(row?.minutes || 0)}`;
              const band = context.dataset.bandKey ? row?.bands?.[context.dataset.bandKey] : null;
              if (band) return ` ${context.dataset.label}: ${formatHoursBoth(band.minutes)} · ${formatCurrency(band.amount)}`;
              return ` ${context.dataset.label}: ${formatCurrency(context.parsed.y)}`;
            },
            footer: (items) => {
              const row = model.rows[items[0]?.dataIndex];
              if (!row) return '';
              const perHour = row.hours > 0 ? row.totalReceived / row.hours : 0;
              return [
                `${translateText('H.E. recebida')}: ${formatCurrency(row.overtimeAmount)}`,
                `${translateText('Total recebido')}: ${formatCurrency(row.totalReceived)}`,
                `${translateText('Por hora')}: ${formatCurrency(perHour)}`
              ];
            }
          }
        }
      },
      scales: {
        x: {
          stacked: true,
          grid: { display: false },
          ticks: { color: textSecondary, font: { size: 10 }, maxRotation: 0, autoSkip: true }
        },
        y: {
          stacked: true,
          beginAtZero: true,
          position: 'left',
          grid: { color: 'rgba(148, 163, 184, 0.14)' },
          ticks: { color: textSecondary, font: { size: 10 }, callback: (value) => formatCompactCurrency(value) },
          title: { display: true, text: translateText('Valor recebido'), color: textSecondary, font: { size: 10 } }
        },
        yHours: {
          beginAtZero: true,
          position: 'right',
          grid: { drawOnChartArea: false },
          ticks: { color: textSecondary, font: { size: 10 }, callback: (value) => `${value}h` },
          title: { display: true, text: translateText('Horas'), color: textSecondary, font: { size: 10 } }
        }
      }
    }
  };
}

function describeForScreenReaders(model) {
  return model.rows
    .filter((row) => row.entriesCount > 0)
    .map((row) => `${formatCompetenceLabel(row.paidCompetence)}: ${formatHours(row.minutes)}, ${formatCurrency(row.totalReceived)}`)
    .join('; ');
}

export function renderOvertimeMonthlyChart(target = globalThis) {
  const card = byId(target, 'overtime-chart-card');
  const canvas = byId(target, 'overtime-chart-canvas');
  const chartWrap = byId(target, 'overtime-chart-wrap');
  const empty = byId(target, 'overtime-chart-empty');
  if (!card || !canvas || !chartWrap) return null;

  const records = getRecords(target);
  syncPersonSelect(target, listOvertimePeople(records));
  const model = buildOvertimeMonthlyChart({
    records,
    person: selectedPerson,
    endCompetence: getEndCompetence(target),
    calculateDsr: calculateDsrFrom(target)
  });

  renderTotals(target, model);
  chartWrap.classList.toggle('hidden', !model.hasData);
  empty?.classList.toggle('hidden', model.hasData);
  destroyChart();
  if (!model.hasData || typeof target.Chart !== 'function') return model;

  canvas.setAttribute('aria-label', `${translateText('Gráfico de horas extras e valor recebido por mês')}. ${describeForScreenReaders(model)}`);
  chartInstance = new target.Chart(canvas, buildChartConfig(target, model));
  return model;
}
