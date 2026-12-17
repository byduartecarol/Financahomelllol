/* Etapa 2: contas e cartões (etiquetas), lançar gastos/receitas, extrato.
   Registros no store "records" (por perfil):
   - wallet: { type:'wallet', kind:'conta'|'cartao', name, closeDay, dueDay }
   - tx:     { type:'tx', dir:'out'|'in', cents, cat, pay, wallet, ess, parcelas, desc, date:'AAAA-MM-DD' } */
(function () {
  window.Lanc = function (X) {
    const { S, esc } = X;
    const M = window.Money;
    const brl = M.brl;
    const today = () => M.ymd(new Date());

    /* ---------- dados ---------- */
    const txs = () => S.recs.filter((r) => r.type === 'tx');
    // Em qual mês um gasto no cartão conta? 'fatura' (padrão): no mês em que a fatura vence, parcela por parcela.
    // 'compra': no dia da compra, valor inteiro.
    // Gastos do mês contam pela data da compra (inclusive cartão). O que sai da conta é outra conta: saidaConta().
    const cardMode = () => 'compra';
    // Modo simples: esconde funções avançadas (os dados continuam salvos)
    const simple = () => !!(S.cur && S.cur.prefs && S.cur.prefs.simpleMode);
    const SIMPLE_HIDE = ['goRotina', 'goCaixa2'];
    // Dinheiro que saiu da conta no mês: Pix, débito, dinheiro (inclui contas e parcelas pagas assim) + faturas pagas no mês.
    function saidaConta(key) {
      const nc = txs().filter((r) => r.dir === 'out' && r.pay !== 'credito' && String(r.date).slice(0, 7) === key).reduce((a, r) => a + r.cents, 0);
      const fats = S.recs.filter((r) => r.type === 'fatpaid' && r.paidAt && M.mkey(new Date(r.paidAt)) === key).map((r) => {
        const ov = S.recs.find((x) => x.type === 'fatval' && x.wallet === r.wallet && x.key === r.key);
        const w = S.recs.find((x) => x.id === r.wallet);
        return { name: w ? w.name : 'cartão', wallet: r.wallet, key: r.key, cents: r.cents || (ov ? ov.cents : 0), paidAt: r.paidAt };
      });
      return { nc, fats, total: nc + fats.reduce((a, f) => a + f.cents, 0) };
    }
    const cardOf = (r) => r.pay === 'credito' && r.dir === 'out' && S.recs.find((x) => x.id === r.wallet && x.kind === 'cartao');
    function txIn(key) {
      const all = txs();
      if (cardMode() !== 'fatura') return all.filter((r) => String(r.date).slice(0, 7) === key);
      const out = [];
      all.forEach((r) => {
        const w = cardOf(r);
        if (!w) { if (String(r.date).slice(0, 7) === key) out.push(r); return; }
        const k0 = M.faturaOf(r.date, w.closeDay, w.dueDay), n = r.parcelas || 1;
        const i = (Number(key.slice(0, 4)) - Number(k0.slice(0, 4))) * 12 + Number(key.slice(5)) - Number(k0.slice(5));
        if (i < 0 || i >= n) return;
        out.push(n === 1 && i === 0 ? { ...r, viaFatura: w.name } : { ...r, cents: M.split(r.cents, n)[i], parcelaN: i + 1, viaFatura: w.name, fullCents: r.cents });
      });
      return out;
    }
    const monthTx = () => txIn(M.mkey(S.month));
    const wallets = (kind) => S.recs.filter((r) => r.type === 'wallet' && (!kind || r.kind === kind))
      .sort((a, b) => a.name.localeCompare(b.name, 'pt-BR'));
    const wname = (id) => (S.recs.find((r) => r.id === id) || {}).name;
    const sortTx = (a, b) => b.date.localeCompare(a.date) || String(b.createdAt || '').localeCompare(String(a.createdAt || ''));

    const syncCats = () => M.setCustom(S.recs.filter((r) => r.type === 'cat'));
    // Os registros vêm do "caderno" ativo: o do próprio perfil ou o administrado (Finanças da Mãe)
    async function reload() { S.recs = S.cur ? await DB.byProfile(X.ledger()) : []; syncCats(); if (S.cur) { await autoPostSubs(); try { await fixBillTx(); } catch (e) { /* ignora */ } } }

    /* ---------- assinaturas (Fase 2) ----------
       sub: { type:'sub', name, emo, cents, cycle:'mensal'|'anual', day, month (anual: 1-12), pay, wallet, cat,
              trialEnd:'AAAA-MM-DD'|null, startDate, auto:true, active:true }
       Com "auto", cada cobrança que já chegou vira um gasto (tx.subId + tx.subKey = data), uma vez só. */
    const SUB_SUG = [['Netflix', '🎬'], ['Spotify', '🎵'], ['YouTube Premium', '▶️'], ['Disney+', '🏰'], ['Prime Video', '📦'], ['Max', '🎞️'],
      ['Globoplay', '📺'], ['Google One', '☁️'], ['iCloud', '🍎'], ['Academia', '🏋️']];
    const subs = () => S.recs.filter((r) => r.type === 'sub' && r.active !== false).sort((a, b) => a.name.localeCompare(b.name, 'pt-BR'));
    const subStart = (u) => (u.trialEnd && u.trialEnd > (u.startDate || '')) ? u.trialEnd : (u.startDate || '0000-00-00');
    // Datas de cobrança entre duas datas (inclusive), a partir do início/fim do teste
    function subCharges(u, fromStr, toStr) {
      const out = [];
      const start = subStart(u);
      const from = M.parse(fromStr > start ? fromStr : start), to = M.parse(toStr);
      for (let k = M.mkey(new Date(from.getFullYear(), from.getMonth() - 1, 1)); k <= M.mkey(to); k = M.addMonths(k, 1)) {
        if (u.cycle === 'anual' && Number(k.slice(5)) !== Number(u.month || 1)) continue;
        const d = M.dayIn(k, u.day || 1);
        if (d >= from && d <= to) out.push(M.ymd(d));
      }
      return out;
    }
    const nextCharge = (u) => subCharges(u, today(), M.ymd(new Date(new Date().getFullYear() + 1, new Date().getMonth() + 1, 1)))[0] || null;
    const subMonthly = (u) => u.cycle === 'anual' ? Math.round(u.cents / 12) : u.cents;
    const subYearly = (u) => u.cycle === 'anual' ? u.cents : u.cents * 12;
    const trialDays = (u) => u.trialEnd && u.trialEnd >= today() ? Math.round((M.parse(u.trialEnd) - M.parse(today())) / 86400000) : null;
    async function autoPostSubs() {
      for (const u of subs().filter((x) => x.auto !== false)) {
        const dates = subCharges(u, u.startDate || today(), today());
        for (const dt of dates) {
          const done = S.recs.some((r) => (r.type === 'tx' && r.subId === u.id && r.subKey === dt) || (r.type === 'subskip' && r.subId === u.id && r.subKey === dt));
          if (done) continue;
          const rec = { id: Sec.uid(), type: 'tx', dir: 'out', cents: u.cents, cat: u.cat || 'assinaturas', pay: u.pay || 'credito', wallet: u.wallet || null,
            ess: !!u.ess, parcelas: 1, desc: `${u.name} (assinatura)`, date: dt, subId: u.id, subKey: dt, createdAt: new Date().toISOString(), updatedAt: new Date().toISOString(), profileId: X.ledger(),
            ...(() => { const ref = subPlanRef(u, dt.slice(0, 7)); return ref ? { cat: ref.cat, item: ref.item } : {}; })() };
          await DB.put('records', rec); S.recs.push(rec);
        }
      }
    }
    async function put(rec) {
      rec.profileId = X.ledger();
      await DB.put('records', rec);
      const i = S.recs.findIndex((r) => r.id === rec.id);
      if (i >= 0) S.recs[i] = rec; else S.recs.push(rec);
      if (rec.type === 'cat') syncCats();
    }
    async function del(id) { await DB.del('records', id); S.recs = S.recs.filter((r) => r.id !== id); syncCats(); }
    const balanceLabel = (v) => v < 0 ? 'Ficou negativo' : 'Sobrou';
    const fill = (str, vars) => String(str).replace(/\{(\w+)\}/g, (m, k) => (vars[k] !== undefined ? vars[k] : m));

    /* ---------- estado do mês (pra frases do mascote) ---------- */
    function state() {
      const all = monthTx();
      const outL = all.filter((r) => r.dir === 'out');
      const out = M.sum(outL), inn = M.sum(all.filter((r) => r.dir === 'in'));
      const noEss = M.sum(outL.filter((r) => r.ess === false));
      return { n: all.length, out, inn, bal: inn - out, noEss, pctNoEss: out ? noEss / out : 0 };
    }

    /* ---------- faturas do cartão (etapa 3) ----------
       Fatura = mês em que vence (AAAA-MM). Itens: compras no crédito (divididas em parcelas),
       "valor que já estava na fatura" (cardopen) e "parcelamento em andamento" (cardinst). */
    const openKey = (w) => M.faturaOf(today(), w.closeDay, w.dueDay);
    function faturaItems(w, key) {
      const items = [];
      txs().filter((r) => r.wallet === w.id && r.pay === 'credito' && r.dir === 'out').forEach((r) => {
        const n = r.parcelas || 1;
        const k0 = M.faturaOf(r.date, w.closeDay, w.dueDay);
        const parts = M.split(r.cents, n);
        for (let i = 0; i < n; i++) {
          if (M.addMonths(k0, i) === key) items.push({ kind: 'tx', rec: r, cents: parts[i], ess: r.ess, date: r.date, label: n > 1 ? `Parcela ${i + 1}/${n}` : '' });
        }
      });
      S.recs.filter((r) => r.type === 'cardopen' && r.wallet === w.id && r.key === key)
        .forEach((r) => items.push({ kind: 'prev', rec: r, cents: r.cents, ess: r.ess ?? null, date: '', label: 'Já estava na fatura' }));
      S.recs.filter((r) => r.type === 'cardinst' && r.wallet === w.id).forEach((r) => {
        for (let i = 0; i < r.remaining; i++) {
          if (M.addMonths(r.firstKey, i) === key) items.push({ kind: 'prev', rec: r, cents: r.parcela, ess: r.ess ?? null, date: '', label: `Parcela ${r.next + i}/${r.total} · em andamento` });
        }
      });
      return items.sort((a, b) => String(b.date).localeCompare(String(a.date)));
    }
    const paidRec = (w, key) => S.recs.find((r) => r.type === 'fatpaid' && r.wallet === w.id && r.key === key);
    function faturaStatus(w, key) {
      const { close, due } = M.faturaDates(key, w.closeDay, w.dueDay);
      const t = M.parse(today());
      const days = Math.round((due - t) / 86400000);
      const base = { close, due, days };
      if (paidRec(w, key)) return { ...base, id: 'paga', label: 'Paga ✓' };
      if (t < close) return { ...base, id: 'aberta', label: 'Aberta' };
      if (days > 1) return { ...base, id: 'fechada', label: `Fechada · vence em ${days} dias` };
      if (days === 1) return { ...base, id: 'logo', label: 'Vence amanhã' };
      if (days === 0) return { ...base, id: 'hoje', label: 'Vence hoje' };
      return { ...base, id: 'atrasada', label: `Atrasada há ${-days} dia${days === -1 ? '' : 's'}` };
    }
    // Próxima fatura a pagar: a mais antiga, não paga, com valor
    function nextFatura(w) {
      const ok = openKey(w);
      for (const k of [M.addMonths(ok, -2), M.addMonths(ok, -1), ok, M.addMonths(ok, 1)]) {
        const total = M.sum(faturaItems(w, k));
        if (total > 0 && !paidRec(w, k)) return { w, key: k, total, st: faturaStatus(w, k) };
      }
      return null;
    }
    /* ---------- contas fixas (etapa 4) ----------
       bill:    { type:'bill', name, emo, kind:'fixa'|'variavel', cents (valor ou estimativa), dueDay, cat, ess, startKey }
       billpay: { type:'billpay', bill, key:'AAAA-MM', cents (valor real do mês), paidAt, txId }
       Pagar uma conta cria um lançamento (gasto) ligado a ela. */
    const BILL_SUG = [['Aluguel', '🏠', 'fixa'], ['Condomínio', '🏢', 'fixa'], ['Luz', '💡', 'variavel'], ['Água', '💧', 'variavel'], ['Gás', '🔥', 'variavel'],
      ['Internet', '📶', 'fixa'], ['Celular', '📱', 'fixa'], ['Plano de saúde', '🩺', 'fixa'], ['Escola / faculdade', '📚', 'fixa'], ['IPTU', '🏛️', 'fixa'], ['Seguro', '🛡️', 'fixa']];
    const bills = () => S.recs.filter((r) => r.type === 'bill' && !r.archived).sort((a, b) => a.dueDay - b.dueDay || a.name.localeCompare(b.name, 'pt-BR'));
    const billPay = (b, key) => S.recs.find((r) => r.type === 'billpay' && r.bill === b.id && r.key === key);
    // Variável: média dos últimos 3 meses com valor real (antes do mês pedido); sem histórico, usa a estimativa
    function billAvg(b, key) {
      const vals = S.recs.filter((r) => r.type === 'billpay' && r.bill === b.id && r.key < key && r.cents > 0)
        .sort((x, y) => y.key.localeCompare(x.key)).slice(0, 3).map((r) => r.cents);
      return vals.length ? Math.round(vals.reduce((a, c) => a + c, 0) / vals.length) : b.cents;
    }
    function dueStatus(due, paid) {
      const days = Math.round((due - M.parse(today())) / 86400000);
      if (paid) return { id: 'paga', label: 'Paga ✓', days, due };
      if (days > 3) return { id: 'aberta', label: `Vence em ${days} dias`, days, due };
      if (days > 1) return { id: 'logo', label: `Vence em ${days} dias`, days, due };
      if (days === 1) return { id: 'logo', label: 'Vence amanhã', days, due };
      if (days === 0) return { id: 'hoje', label: 'Vence hoje', days, due };
      return { id: 'atrasada', label: `Atrasada há ${-days} dia${days === -1 ? '' : 's'}`, days, due };
    }
    // Quem paga: 'eu' (padrão), 'outro' (ex.: Mãe paga; só acompanho) ou 'dividido' (minha parte = share %)
    const myPart = (b, cents) => b.payer === 'outro' ? 0 : b.payer === 'dividido' ? Math.round(cents * (b.share || 50) / 100) : cents;
    const payerLabel = (b) => b.payer === 'outro' ? `${b.payerName || 'Outra pessoa'} paga` : b.payer === 'dividido' ? `Dividido · sua parte ${b.share || 50}%` : '';
    function billInst(b, key) {
      const bp = billPay(b, key);
      const real = bp && bp.cents ? bp.cents : null;
      const est = b.kind === 'fixa' ? b.cents : billAvg(b, key);
      const due = M.dayIn(key, b.dueDay);
      const cents = real ?? est;
      return { b, key, bp, real, est, cents, mine: myPart(b, cents), due, st: dueStatus(due, !!(bp && bp.paidAt)), estimated: b.kind === 'variavel' && !real };
    }
    // Tudo que vence no mês (contas fixas + faturas). No mês atual inclui atrasadas dos 2 meses anteriores.
    const monthsDiff = (a, b) => (Number(b.slice(0, 4)) - Number(a.slice(0, 4))) * 12 + Number(b.slice(5)) - Number(a.slice(5));
    function dueList(key) {
      const keys = key === M.mkey(new Date()) ? [M.addMonths(key, -2), M.addMonths(key, -1), key] : [key];
      const out = [];
      keys.forEach((k) => {
        bills().filter((b) => (b.startKey || '0000-00') <= k).forEach((b) => {
          const i = billInst(b, k);
          if (k !== key && i.st.id === 'paga') return;
          out.push({ kind: 'bill', id: b.id, key: k, name: b.name + (k !== key ? ` (${M.monthName(k)})` : ''), emo: b.emo || '🧾',
            cents: i.cents, mine: i.mine, other: b.payer === 'outro', payer: payerLabel(b), estimated: i.estimated, st: i.st, due: i.due, paid: i.st.id === 'paga' });
        });
        debts().filter((d) => debtStart(d) <= k).forEach((d) => {
          const paidTx = debtPaidIn(d, k);
          const due = M.dayIn(k, d.dueDay || 10);
          const st = dueStatus(due, !!paidTx);
          if (k !== key && st.id === 'paga') return;
          out.push({ kind: 'debt', id: d.id, key: k, name: d.name + ` (${Math.min(d.total, d.pagas + (paidTx ? 0 : 1))}/${d.total})` + (k !== key ? ` (${M.monthName(k)})` : ''), emo: d.emo || '💸',
            cents: d.parcela, mine: d.parcela, st, due, paid: !!paidTx });
        });
        wallets('cartao').forEach((w) => {
          const ov = S.recs.find((x) => x.type === 'fatval' && x.wallet === w.id && x.key === k);
          const tot = ov ? ov.cents : M.sum(faturaItems(w, k));
          if (!tot) return;
          const fs = faturaStatus(w, k);
          const st = fs.id === 'paga' ? dueStatus(fs.due, true) : fs.id === 'aberta' ? { ...dueStatus(fs.due, false), id: 'aberta', label: `Aberta · fecha ${M.shortDate(fs.close)}` } : dueStatus(fs.due, false);
          if (k !== key && st.id === 'paga') return;
          const np = faturaItems(w, k).filter((it) => /^Parcela|parcela/.test(it.label || '') || it.kind === 'inst').length;
          out.push({ kind: 'fatura', id: w.id, key: k, name: `Fatura ${w.name}` + (np ? ` · ${np} parcela${np > 1 ? 's' : ''}` : '') + (k !== key ? ` (${M.monthName(k)})` : ''), emo: '💳', cents: tot, mine: tot, st, due: fs.due, paid: st.id === 'paga' });
        });
      });
      // compras parceladas no crédito sem cartão escolhido: não caem em fatura nenhuma, então aparecem aqui
      txs().filter((r) => r.dir === 'out' && r.pay === 'credito' && (r.parcelas || 1) > 1 && !wallets('cartao').some((w) => w.id === r.wallet)).forEach((r) => {
        const k0 = M.mkey(M.parse(r.date)); const i = monthsDiff(k0, key);
        if (i < 0 || i >= r.parcelas) return;
        const due = M.dayIn(key, Number(r.date.slice(8, 10)));
        out.push({ kind: 'parc', id: r.id, key, name: `${r.desc || M.cat(r.cat).nome} (parcela ${i + 1}/${r.parcelas})`, emo: '🧾', cents: M.split(r.cents, r.parcelas)[i], mine: M.split(r.cents, r.parcelas)[i],
          st: { id: 'aberta', label: 'Sem cartão: toque pra escolher' }, due, paid: false });
      });
      const rank = { atrasada: 0, hoje: 1, logo: 2, aberta: 3, paga: 9 };
      return out.sort((a, b) => (rank[a.st.id] ?? 5) - (rank[b.st.id] ?? 5) || a.due - b.due);
    }
    const dueRow = (d) => `<button class="due-row ${d.paid ? 'paid' : ''}" data-action="${d.kind === 'bill' ? 'openBill' : d.kind === 'debt' ? 'openDebt' : d.kind === 'parc' ? 'editTx' : 'openFatura'}" data-id="${esc(d.id)}" data-k="${d.key}">
        <span class="check ${d.paid ? 'on' : ''}" aria-hidden="true">${d.paid ? '✓' : ''}</span>
        <span class="tx-mid"><b>${esc(d.emo)} ${esc(d.name)}</b><small>vence ${M.shortDate(d.due)}${d.payer ? ` · <span class="payer ${d.other ? 'other' : ''}">${esc(d.payer)}</span>` : ''}${d.estimated ? ' · <span class="hint-in">estimado: toque pra informar o valor</span>' : ''}</small></span>
        <span class="fat-r"><b class="${d.other ? 'muted' : ''}">${d.estimated ? '~' : ''}${brl(d.mine !== undefined && !d.other ? d.mine : d.cents)}</b><span class="st st-${d.st.id}">${esc(d.st.label)}</span></span></button>`;

    /* ---------- dívidas (Fase 3) ----------
       debt: { type:'debt', name, emo, creditor, parcela, total, pagas, juros (% ao mês, opcional), saldo (opcional),
               dueDay, pay, wallet, quitada, negs:[{date,text}], isNew, createdAt }
       Pagar a parcela cria um gasto (tx.debtId + tx.debtN) e soma 1 em "pagas". */
    const debts = (all) => S.recs.filter((r) => r.type === 'debt' && (all || !r.quitada)).sort((a, b) => a.name.localeCompare(b.name, 'pt-BR'));
    const bankKey = (t) => String(t || '').toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '');
    const debtsOfWallet = (w) => debts().filter((d) => d.wallet === w.id || (d.creditor && M.BANCOS.some((b) => bankKey(d.creditor) === bankKey(b) && bankKey(w.name).includes(bankKey(b)))));
    const DEBT_KINDS = [['emprestimo', '🏦', 'Empréstimos e financiamentos'], ['parcelado', '🧾', 'Contas parceladas (carnê, crediário…)'], ['acordo', '🤝', 'Acordos e renegociações']];
    // Parcelados no CARTÃO que ainda têm parcelas pela frente (só pra consulta: já estão nas faturas)
    function cardInstallments() {
      const out = [];
      txs().filter((r) => r.pay === 'credito' && r.dir === 'out' && (r.parcelas || 1) > 1).forEach((r) => {
        const w = S.recs.find((x) => x.id === r.wallet && x.kind === 'cartao');
        const k0 = w ? M.faturaOf(r.date, w.closeDay, w.dueDay) : M.mkey(M.parse(r.date));
        const nowK = w ? M.faturaOf(today(), w.closeDay, w.dueDay) : M.mkey(new Date());
        const idx = (Number(nowK.slice(0, 4)) - Number(k0.slice(0, 4))) * 12 + Number(nowK.slice(5)) - Number(k0.slice(5));
        const left = r.parcelas - Math.max(0, idx);
        if (left > 0) out.push({ name: r.desc || M.cat(r.cat).nome, card: w ? w.name : 'cartão', parcela: Math.round(r.cents / r.parcelas), left, total: r.parcelas });
      });
      S.recs.filter((r) => r.type === 'cardinst').forEach((r) => {
        const w = S.recs.find((x) => x.id === r.wallet);
        const nowK = w ? M.faturaOf(today(), w.closeDay, w.dueDay) : M.mkey(new Date());
        const idx = (Number(nowK.slice(0, 4)) - Number(r.firstKey.slice(0, 4))) * 12 + Number(nowK.slice(5)) - Number(r.firstKey.slice(5));
        const left = r.remaining - Math.max(0, idx);
        if (left > 0) out.push({ name: r.desc, card: w ? w.name : 'cartão', parcela: r.parcela, left, total: r.total });
      });
      return out;
    }
    const restantes = (d) => Math.max(0, d.total - d.pagas);
    const saldoDe = (d) => d.saldo && d.saldo > 0 ? d.saldo : d.parcela * restantes(d);
    const debtPaidIn = (d, key) => txs().find((r) => r.debtId === d.id && (r.debtKey || String(r.date).slice(0, 7)) === key)
      || ((d.paidKeys || []).includes(key) || (d.startKey && key < d.startKey) ? { prepaid: true } : null);
    // começa no mês em que foi cadastrada (versões antigas pulavam o mês quando ela "já estava paga")
    const debtStart = (d) => { const cm = M.mkey(new Date(d.createdAt || Date.now())); return d.startKey && d.startKey < cm ? d.startKey : cm; };
    // Dias sem dívida nova: desde a última dívida marcada como "fiz agora" (ou desde que começou a anotar dívidas)
    function diasSemDivida() {
      const all = debts(true);
      if (!all.length) return null;
      const news = all.filter((d) => d.isNew).map((d) => d.createdAt).sort();
      const base = news.length ? news[news.length - 1] : all.map((d) => d.createdAt).sort()[0];
      return Math.max(0, Math.floor((M.parse(today()) - M.parse(M.ymd(new Date(base)))) / 86400000));
    }
    // Plano de quitação (aproximado, sem juros): parcelas normais + extra no "foco"; parcela de dívida quitada vira extra (bola de neve)
    function payoffPlan(mode, extra) {
      const list = debts().map((d) => ({ d, bal: saldoDe(d) }));
      list.sort(mode === 'juros' ? (a, b) => (b.d.juros || 0) - (a.d.juros || 0) || a.bal - b.bal : (a, b) => a.bal - b.bal);
      const res = new Map();
      let freed = 0;
      for (let mth = 1; mth <= 600 && list.some((x) => x.bal > 0); mth++) {
        let pool = extra + freed;
        list.forEach((x) => { if (x.bal > 0) x.bal -= Math.min(x.bal, x.d.parcela); });
        for (const x of list) { if (x.bal > 0 && pool > 0) { const pay = Math.min(pool, x.bal); x.bal -= pay; pool -= pay; } }
        list.forEach((x) => { if (x.bal <= 0 && !res.has(x.d.id)) { res.set(x.d.id, mth); freed += x.d.parcela; } });
      }
      return { order: list.map((x) => x.d), months: res };
    }

    /* ---------- orçamento planejado × real (Fase 2) ----------
       plan: { type:'plan', key:'AAAA-MM', out:{cat:centavos}, in:{cat:centavos} }
       Vale para o mês da chave e os seguintes, até existir outro plano. */
    const planRec = (key) => S.recs.filter((r) => r.type === 'plan' && r.key <= key).sort((a, b) => b.key.localeCompare(a.key))[0] || null;
    // itens do planejamento (ex.: Casa → Aluguel, Luz) e a qual item cada lançamento pertence
    const nk = (t) => String(t || '').toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '').trim();
    function planItems(dir, cat, key) {
      const pr = planRec(key); if (!pr || !pr.items) return [];
      return (pr.items[(dir === 'in' ? 'in:' : '') + cat] || []).filter((it) => (it.name || '').trim());
    }
    // Em qual item do planejamento uma conta fixa entra: o escolhido na conta, ou um item com nome parecido em qualquer categoria
    // Gastos de contas pagas que ficaram fora do item do planejamento: corrige categoria e item
    async function fixBillTx(only, force) {
      for (const t of txs().filter((r) => (r.billId || r.debtId || r.subId) && (!only || r.billId === only || r.debtId === only || r.subId === only) && (force || !r.item))) {
        const src = S.recs.find((x) => x.id === (t.billId || t.debtId || t.subId)); if (!src) continue;
        const key = String(t.date).slice(0, 7);
        const ref = t.billId ? billPlanRef(src, key) : t.debtId ? debtPlanRef(src, key) : subPlanRef(src, key); if (!ref) continue;
        if (t.cat !== ref.cat || t.item !== ref.item) { t.cat = ref.cat; t.item = ref.item; await put(t); }
      }
    }
    function planAllItems(key) {
      const pr = planRec(key); const all = [];
      if (pr && pr.items) Object.entries(pr.items).forEach(([k, its]) => { if (!k.startsWith('in:')) its.forEach((it) => { if ((it.name || '').trim()) all.push({ cat: k, item: it.name, cents: it.cents || 0 }); }); });
      return all;
    }
    const GENERIC = new Set(['emprestimo', 'divida', 'conta', 'parcela', 'de', 'da', 'do', 'tv', 'plano']);
    const toks = (t) => nk(t).split(/[^a-z0-9]+/).filter((w) => w.length >= 2 && !GENERIC.has(w));
    function matchRef(all, { name, extra = '', cat, cents, planCat, planItem }) {
      if (planItem) { const f = all.find((x) => x.cat === planCat && nk(x.item) === nk(planItem)); if (f) return f; }
      const bn = nk(name);
      const sim = (a) => { const x = nk(a); return x.length >= 3 && bn.length >= 3 && (x === bn || bn.includes(x) || x.includes(bn)); };
      const tkName = new Set(toks(name)), tkAll = new Set([...toks(name), ...toks(extra)]);
      const tsim = (set) => (a) => toks(a).some((w) => set.has(w));
      const one = (arr) => (arr.length === 1 ? arr[0] : null);
      return all.find((x) => x.cat === cat && sim(x.item))
        || one(all.filter((x) => x.cat === cat && cents && x.cents === cents))
        || all.find((x) => sim(x.item))
        || one(all.filter((x) => x.cat === cat && tsim(tkName)(x.item)))
        || one(all.filter((x) => x.cat === cat && tsim(tkAll)(x.item)))
        || null;
    }
    function billPlanRef(b, key) { return matchRef(planAllItems(key), { name: b.name, cat: b.cat, cents: b.cents, planCat: b.planCat, planItem: b.planItem }); }
    function subPlanRef(u, key) { return matchRef(planAllItems(key), { name: u.name, cat: u.cat || 'assinaturas', cents: u.cents, planCat: u.planCat, planItem: u.planItem }); }
    function debtPlanRef(d, key) { return matchRef(planAllItems(key), { name: d.name, extra: d.creditor, cat: 'dividas', cents: d.parcela, planCat: d.planCat, planItem: d.planItem }); }
    function itemOf(r, items) {
      if (!items.length) return null;
      if (r.item) return items.find((it) => nk(it.name) === nk(r.item)) || null;
      const d = nk(r.desc); if (!d) return null;   // lançamentos antigos: casa pela descrição ("Luz", "Conta de luz")
      return items.find((it) => d === nk(it.name) || d.startsWith(nk(it.name) + ' ') || d.endsWith(' ' + nk(it.name))) || null;
    }
    function itemStatus(r) {
      const its = planItems(r.dir, r.cat, r.date.slice(0, 7)); const it = itemOf(r, its); if (!it) return null;
      const key = cardOf(r) && cardMode() === 'fatura' ? (() => { const w = cardOf(r); return M.faturaOf(r.date, w.closeDay, w.dueDay); })() : r.date.slice(0, 7);
      const real = txIn(key).filter((x) => x.dir === r.dir && x.cat === r.cat && itemOf(x, its) === it).reduce((a, x) => a + x.cents, 0);
      return { it, real, key };
    }
    function budget(key) {
      const pr = planRec(key);
      const pOut = (pr && pr.out) || {}, pIn = (pr && pr.in) || {};
      const pItems = (pr && pr.items) || {};
      const tx = txIn(key);
      const realBy = (dir) => { const m = {}; tx.filter((r) => r.dir === dir).forEach((r) => { m[r.cat] = (m[r.cat] || 0) + r.cents; }); return m; };
      const rOut = realBy('out'), rIn = realBy('in');
      const rows = (pl, re, pre = '') => [...new Set([...Object.keys(pl).filter((k) => pl[k] > 0), ...Object.keys(re)])]
        .map((cat) => {
          const items = (pItems[pre + cat] || []).filter((it) => (it.name || '').trim() || it.cents);
          const ctx = tx.filter((r) => r.cat === cat && r.dir === (pre ? 'in' : 'out'));
          const itReal = items.map((it) => ctx.filter((r) => itemOf(r, items) === it).reduce((a, r) => a + r.cents, 0));
          const loose = ctx.filter((r) => !itemOf(r, items)).reduce((a, r) => a + r.cents, 0);
          return { cat, c: M.cat(cat), plan: pl[cat] || 0, real: re[cat] || 0, items, itReal, loose };
        })
        .sort((a, b) => (b.plan || b.real) - (a.plan || a.real));
      const tot = (o) => Object.values(o).reduce((a, v) => a + (v || 0), 0);
      return { has: !!pr, inherited: pr && pr.key !== key ? pr.key : null, out: rows(pOut, rOut), inn: rows(pIn, rIn, 'in:'),
        planOut: tot(pOut), planIn: tot(pIn), realOut: tot(rOut), realIn: tot(rIn) };
    }
    const pctCls = (real, plan, income) => !plan ? 'none' : income ? (real >= plan ? 'ok' : 'low') : real > plan ? 'over' : real >= plan * 0.8 ? 'near' : 'ok';
    function budgetRow(r, income) {
      const cls = pctCls(r.real, r.plan, income);
      const pct = r.plan ? Math.min(100, Math.round(r.real / r.plan * 100)) : 100;
      const diff = r.plan - r.real;
      const note = !r.plan ? 'sem planejamento' : income ? (diff > 0 ? `faltam entrar ${brl(diff)}` : 'recebido ✓') : diff >= 0 ? `sobram ${brl(diff)}` : `passou ${brl(-diff)}`;
      const items = r.items || [];
      return `<button class="bud-row ${cls}" data-action="xcat" data-v="${esc(r.cat)}">
        <div class="bud-top"><span>${esc(r.c.emo)} ${esc(r.c.nome)}</span><span><b>${brl(r.real)}</b>${r.plan ? ` <small>de ${brl(r.plan)}</small>` : ''}</span></div>
        <div class="bud-bar"><div style="width:${pct}%"></div></div>
        <small class="bud-note">${note} ›</small>
        ${items.length ? `<span class="sub-items">${items.map((it, i) => {
          const re = r.itReal[i] || 0, c2 = pctCls(re, it.cents, income), p2 = it.cents ? Math.min(100, Math.round(re / it.cents * 100)) : 100;
          const d2 = (it.cents || 0) - re;
          return `<span class="sub-item ${c2}"><span class="si-top"><span>${esc(it.name || 'Item')}</span><span>${brl(re)} <small>de ${brl(it.cents || 0)}</small></span></span>
            <span class="bud-bar sm"><span style="width:${p2}%"></span></span>
            <small>${!it.cents ? '' : income ? (d2 > 0 ? `faltam ${brl(d2)}` : 'recebido ✓') : d2 === 0 ? "certinho no planejado ✓" : d2 > 0 ? `sobram ${brl(d2)}` : `passou ${brl(-d2)}`}</small></span>`;
        }).join('')}${r.loose ? `<span class="sub-item loose"><span class="si-top"><span>Sem item</span><span>${brl(r.loose)}</span></span><small>lançado em ${esc(r.c.nome)} sem escolher o item</small></span>` : ''}</span>` : ''}</button>`;
    }
    function planCard() {
      const key = M.mkey(S.month);
      const bd = budget(key);
      if (!bd.has) return `<section class="card soft plan-cta"><h3>📊 Orçamento do mês</h3>
        <p class="small">Diga quanto espera gastar e receber em cada categoria, e eu mostro o real × o esperado.</p>
        <button class="btn primary" data-action="planEdit">Planejar meu mês</button></section>`;
      const pct = bd.planOut ? Math.min(100, Math.round(bd.realOut / bd.planOut * 100)) : 0;
      const hot = bd.out.filter((r) => r.plan && r.real >= r.plan * 0.8).slice(0, 3);
      return `<section class="card plan-card"><button class="plan-btn" data-action="goPlan">
        <div class="bud-top"><span><b>📊 Orçamento</b></span><span><b>${brl(bd.realOut)}</b> <small>de ${brl(bd.planOut)}</small></span></div>
        <div class="bud-row ${pctCls(bd.realOut, bd.planOut)}"><div class="bud-bar"><div style="width:${pct}%"></div></div></div>
        ${hot.length ? `<small class="bud-note">${hot.map((r) => `${r.c.emo} ${esc(r.c.nome)} ${r.real > r.plan ? 'passou' : 'quase no limite'}`).join(' · ')}</small>` : '<small class="bud-note">Tudo dentro do planejado ✓</small>'}
        <span class="link">Ver orçamento completo</span></button></section>`;
    }

    /* Reação do mascote ao salvar um lançamento: olha o mês inteiro, não só o gasto. */
    function reaction(rec) {
      const t = X.tone(S.cur);
      const m = state();
      const vars = { valor: brl(rec.cents), cat: M.cat(rec.cat).nome, sobra: brl(m.bal), saiu: brl(m.out) };
      const say = (situ) => fill(X.catFala(t, situ), vars);
      if (rec.dir === 'in') {
        const before = m.bal - rec.cents;
        if (before < 0 && m.bal >= 0) return { mood: 'feliz', fala: say('saiuDoVermelho'), fx: 'celebrate' };
        return { mood: 'feliz', fala: say('receitaSalva'), fx: 'celebrate' };
      }
      const rowP = budget(String(rec.date).slice(0, 7)).out.find((r) => r.cat === rec.cat);
      // Gasto grande mas dentro do planejado da categoria não assusta
      const big = M.isBig(rec.cents, m.inn) && !(rowP && rowP.plan && rowP.real <= rowP.plan * 0.8);
      const noEss = rec.ess === false;
      const wasPositive = m.bal + rec.cents >= 0;
      if (m.inn === 0) return { mood: big ? 'surpreso' : 'normal', fala: say(big ? 'gastoAlto' : 'gastoSemEntrada'), fx: big ? 'surprise' : '' };
      if (m.bal < 0 && wasPositive && m.inn > 0) return { mood: 'preocupado', fala: say('virouNegativo') };
      // Limite (orçamento) da categoria
      const row = budget(String(rec.date).slice(0, 7)).out.find((r) => r.cat === rec.cat);
      if (row && row.plan) {
        const before = row.real - rec.cents;
        vars.plano = brl(row.plan); vars.real = brl(row.real); vars.passou = brl(row.real - row.plan);
        if (row.real > row.plan && before <= row.plan) return { mood: 'triste', fala: say('passouLimite') };
        if (row.real > row.plan) return { mood: 'preocupado', fala: say('foraLimite') };
        if (row.real >= row.plan * 0.8 && before < row.plan * 0.8) return { mood: 'preocupado', fala: say('quaseLimite') };
      }
      if (m.bal < 0) {
        if (noEss) return t === 'debochado' ? { mood: 'bravo', fala: say('gastoNegNaoEss'), fx: 'angry' } : { mood: 'preocupado', fala: say('gastoNegNaoEss') };
        return { mood: big ? 'triste' : 'preocupado', fala: say(big ? 'gastoNegAlto' : 'gastoNeg') };
      }
      if (m.bal < m.inn * 0.1) return { mood: 'preocupado', fala: say(noEss ? 'gastoApertadoNaoEss' : 'gastoApertado') };
      if (big) return { mood: 'surpreso', fala: say('gastoAlto'), fx: 'surprise' };
      return { mood: noEss ? 'normal' : 'feliz', fala: say(noEss ? 'gastoNaoEss' : 'gastoEss') };
    }

    const quando = (st) => st.days === 0 ? 'hoje' : st.days === 1 ? 'amanhã' : `em ${st.days} dias`;
    const fatLabel = (key) => `Fatura de ${M.monthName(key)}`;

    /* ---------- pedacinhos de tela ---------- */
    const btns = (action, opts, value, cls = 'chip') => opts.map(([v, l]) =>
      `<button class="${cls} ${String(value) === String(v) ? 'on' : ''}" data-action="${action}" data-v="${esc(v)}" aria-pressed="${String(value) === String(v)}">${l}</button>`).join('');

    function txRow(r) {
      const c = M.cat(r.cat);
      const bits = [];
      if (r.desc) bits.push(c.nome);
      if (r.item && nk(r.item) !== nk(r.desc)) bits.push(r.item);
      if (r.pay) bits.push(M.pay(r.pay).nome);
      if (r.wallet && wname(r.wallet)) bits.push(wname(r.wallet));
      const cw = r.pay === 'credito' && S.recs.find((x) => x.id === r.wallet && x.kind === 'cartao');
      if (r.parcelaN) bits.push(`parcela ${r.parcelaN}/${r.parcelas} de ${brl(r.fullCents)}`);
      else if (r.parcelas > 1) bits.push(`${r.parcelas}x de ${brl(Math.round(r.cents / r.parcelas))}`);
      if (r.viaFatura && String(r.date).slice(0, 7) !== M.mkey(S.month)) bits.push(`compra de ${M.shortDate(M.parse(r.date))}, conta na fatura deste mês`);
      else if (cw) bits.push(`fatura de ${M.monthName(M.faturaOf(r.date, cw.closeDay, cw.dueDay)).slice(0, 3)}`);
      if (r.dir === 'out' && r.ess === false) bits.push('não essencial');
      return `<button class="tx-row" data-action="editTx" data-id="${esc(r.id)}">
        <span class="tx-emo" aria-hidden="true">${c.emo}</span>
        <span class="tx-mid"><b>${esc(r.desc || c.nome)}</b><small>${esc(bits.join(' · '))}</small></span>
        <span class="tx-amt ${r.dir}">${r.dir === 'out' ? '−' : '+'}${brl(r.cents)}</span></button>`;
    }

    function monthNav() {
      return `<section class="month-nav">
        <button class="round" data-action="month" data-d="-1" aria-label="Mês anterior">‹</button>
        <b>${X.monthLabel(S.month)}</b>
        <button class="round" data-action="month" data-d="1" aria-label="Próximo mês">›</button></section>`;
    }

    /* ---------- tela inicial: blocos ---------- */
    function home() {
      const all = monthTx();
      const out = M.sum(all.filter((r) => r.dir === 'out'));
      const inn = M.sum(all.filter((r) => r.dir === 'in'));
      const recent = all.slice().sort(sortTx).slice(0, 4);
      const bal = inn - out;
      const dl = dueList(M.mkey(S.month));
      const falta = dl.filter((d) => !d.paid).reduce((a, d) => a + (d.other ? 0 : d.mine), 0);
      const pend = dl.filter((d) => !d.paid && !d.other).length;
      const others = dl.filter((d) => d.other && !d.paid);
      return `${simple() ? `<div class="big4">
          <button data-action="novo" data-dir="out"><span>💸</span>Gastei</button>
          <button data-action="novo" data-dir="in"><span>💰</span>Recebi</button>
          <button data-action="goContas"><span>🧾</span>Contas</button>
          <button data-action="goCaixinhas"><span>🐷</span>Guardar</button></div>` : ''}
        ${(() => {
          const key = M.mkey(S.month), sc = saidaConta(key);
          const ini = ((S.cur.prefs.startBal || {})[key]);
          const tem = (ini || 0) + inn - sc.total, depois = tem - falta;
          return `<section class="card total">
          <span>💰 Você tem agora <small>(em ${X.monthLabel(S.month).split(' de ')[0].toLowerCase()})</small></span>
          <strong>${brl(tem)}</strong>
          <span class="sub">${ini !== undefined ? `tinha ${brl(ini)} no dia 1 + ` : ''}entrou ${brl(inn)} − saiu da conta ${brl(sc.total)}${sc.fats.length ? ` <small>(com ${sc.fats.length} fatura${sc.fats.length > 1 ? 's' : ''})</small>` : ''}</span>
          <button class="link light" data-action="startBal">${ini !== undefined ? '✏️ mudar quanto eu tinha no dia 1' : '➕ tinha dinheiro no dia 1? coloque aqui'}</button>
          <div class="tot-split">
            <div><small>🧾 Falta pagar</small><b>${brl(falta)}</b><small>${dl.length ? (pend ? `${pend} conta(s)` : 'tudo pago ✓') : 'sem contas fixas'}</small></div>
            <div class="${depois < 0 ? 'neg-box' : ''}"><small>${depois < 0 ? '⚠️ Vai faltar' : '✅ Vai sobrar'}</small><b>${brl(Math.abs(depois))}</b><small>depois de pagar tudo</small></div>
          </div>
          <span class="sub">🛒 Gastos do mês (pro orçamento): <b>${brl(out)}</b> <small>· inclui o que foi no cartão</small></span>
          ${others.length ? `<span class="sub">Outras pessoas pagam: ${brl(M.sum(others))} (${others.length} conta${others.length > 1 ? 's' : ''})</span>` : ''}
        `; })()}
        </section>
        ${planCard()}
        <div class="add-row">
          <button class="btn primary big-add" data-action="novo" data-dir="out">＋ Lançar gasto</button>
          <button class="btn big-add in" data-action="novo" data-dir="in">＋ Receita</button>
        </div>
        <section class="card"><h3>Contas do mês</h3>
          ${dl.length ? `<div class="tx-list">${dl.slice(0, 6).map(dueRow).join('')}</div>` : '<p class="empty">Cadastre aluguel, luz, internet… e elas aparecem aqui todo mês num checklist.</p>'}
          <button class="link" data-action="goContas">${dl.length ? (dl.length > 6 ? `Ver todas (${dl.length}) e cadastrar` : 'Ver todas e cadastrar') : '＋ Cadastrar contas fixas'}</button>
        </section>
        <div class="quick-links"><button class="btn" data-action="goResumo">📈 Resumo e gráficos</button><button class="btn" data-action="goDividas">💸 Dívidas${debts().length ? ` (${debts().length})` : ''}</button>
          ${subs().length ? '' : '<button class="btn" data-action="goSubs">📺 Assinaturas</button>'}<button class="btn" data-action="goRelatorio">🖨️ Relatório do mês</button>
          <button class="btn" data-action="goCaixinhas">🐷 Caixinhas${goals().length ? ` (${goals().length})` : ''}</button><button class="btn" data-action="goVontades">🛒 Vontade de comprar</button></div>
        ${(() => { if (simple()) return ''; if (!incs().length && !S.cur.prefs.caixa) return `<section class="card"><button class="plan-btn" data-action="goCaixa2"><b>📅 O dinheiro dá até a próxima entrada?</b><small class="bud-note">Veja contas × entradas dia a dia</small></button></section>`;
          const P = caixaPlan(15);
          return `<section class="card ${P.firstNeg ? 'alert-card' : ''}"><button class="plan-btn" data-action="goCaixa2"><b>📅 Próximos 15 dias: ${P.firstNeg ? `<span class="neg">falta ${brl(-P.min)}</span>` : `fica ${brl(P.end)}`}</b>
            <small class="bud-note">${P.firstNeg ? `fica negativo a partir de ${M.shortDate(M.parse(P.firstNeg))}` : `entra ${brl(P.inT)} · sai ${brl(P.outT)}`}${P.hasStart && P.startDate !== today() ? ' · atualize o valor de hoje' : ''}</small></button></section>`; })()}
        ${(() => { if (simple()) return ''; const key = M.mkey(new Date()); const l = rotActive(key); if (!l.length) return '';
          const dn = l.filter((r) => rotDone(r, key)).length; const d = new Date().getDate();
          const und = l.filter((r) => !rotDone(r, key)).sort((a, b) => (a.day || 99) - (b.day || 99));
          const next = und.find((r) => rotLate(r, key)) || und.find((r) => r.day && r.day >= d) || und[0];
          const late = l.filter((r) => rotLate(r, key)).length;
          return `<section class="card"><button class="plan-btn" data-action="goRotina"><b>✅ Rotina do mês: ${dn} de ${l.length}${late ? ` · <span class="neg">${late} atrasado(s)</span>` : ''}</b>
            <small class="bud-note">${next ? `Próximo: ${esc(next.name)}${next.day ? ` (até dia ${next.day})` : ''}` : 'Tudo feito este mês 🎉'}</small></button></section>`; })()}
        ${(() => { const rw = readyWishes(); if (!rw.length) return '';
          return `<section class="card wish-banner"><button class="plan-btn" data-action="goVontades"><b>🛒 Passaram 24h: ${esc(rw[0].name)}${rw.length > 1 ? ` e mais ${rw.length - 1}` : ''}</b>
            <small class="bud-note">Ainda quer? Toque pra decidir.</small></button></section>`; })()}
        ${(() => {
          const us = subs(); if (!us.length) return '';
          const tr = us.filter((u) => trialDays(u) !== null && trialDays(u) <= 7);
          return `<section class="card"><button class="plan-btn" data-action="goSubs">
            <div class="bud-top"><span><b>📺 Assinaturas</b> <small>(${us.length})</small></span><span><b>${brl(us.reduce((a, u) => a + subMonthly(u), 0))}</b><small>/mês</small></span></div>
            <small class="bud-note">${brl(us.reduce((a, u) => a + subYearly(u), 0))} por ano${tr.length ? ` · ⏳ teste grátis do ${esc(tr[0].name)} acaba ${trialDays(tr[0]) === 0 ? 'hoje' : `em ${trialDays(tr[0])} dia(s)`}` : ''}</small>
            <span class="link">Ver assinaturas</span></button></section>`;
        })()}
        <section class="card">
          <h3>Últimos lançamentos</h3>
          ${recent.length ? `<div class="tx-list">${recent.map(txRow).join('')}</div>
            <button class="link" data-action="tab" data-v="extrato">Ver extrato completo</button>`
            : '<p class="empty">Nada anotado neste mês ainda.</p>'}
        </section>
`;
    }

    // Humor e fala ao entrar, pela situação REAL (prioridade: fatura atrasada > vencendo > negativo > …)
    function moodOnEnter(p) {
      const t = X.tone(p);
      const say = (situ, vars) => fill(X.catFala(t, situ), vars || {});
      const dl = dueList(M.mkey(new Date())).filter((d) => !d.paid);
      const late = dl.find((d) => d.st.id === 'atrasada');
      if (late) return { mood: t === 'acolhedor' ? 'preocupado' : 'triste', fala: say('contaAtrasada', { conta: late.name, valor: brl(late.cents) }) };
      const soon = dl.find((d) => ['hoje', 'logo'].includes(d.st.id));
      if (soon) return { mood: 'preocupado', fala: say('contaVencendo', { conta: soon.name, valor: brl(soon.cents), quando: quando(soon.st) }) };
      const tr = subs().find((u) => trialDays(u) !== null && trialDays(u) <= 3);
      if (tr) { const d = trialDays(tr); return { mood: 'preocupado', fala: say('testeAcabando', { sub: tr.name, quando: d === 0 ? 'hoje' : d === 1 ? 'amanhã' : `em ${d} dias`, valor: brl(tr.cents) }) }; }
      const m = state();
      const vars = { saiu: brl(m.out), sobra: brl(m.bal), pct: Math.round(m.pctNoEss * 100) + '%', n: m.n };
      if (!m.n) return { mood: 'dormindo', fala: say('vazio') };
      if (m.inn === 0 && m.out > 0) return { mood: 'normal', fala: say('semEntrada', vars) };
      if (m.bal < 0) return { mood: 'preocupado', fala: say('negativo', vars) };
      if (m.bal < m.inn * 0.1) return { mood: 'preocupado', fala: say('apertado', vars) };
      const over = budget(M.mkey(new Date())).out.filter((r) => r.plan && r.real > r.plan);
      if (over.length) return { mood: 'preocupado', fala: say('limiteEstourado', { ...vars, cat: over[0].c.nome, plano: brl(over[0].plan), real: brl(over[0].real), n: over.length }) };
      const all = dueList(M.mkey(new Date()));
      if (all.length && all.every((d) => d.paid || d.other)) return { mood: 'feliz', fala: say('tudoPago', vars) };
      if (m.out >= 10000 && m.pctNoEss >= 0.4) return { mood: 'normal', fala: say('naoEss', vars) };
      return { mood: 'feliz', fala: say('resumo', vars) };
    }

    /* ---------- lançar / editar ---------- */
    function newForm(dir) {
      const pr = S.cur.prefs;
      return { id: null, dir, cents: 0, cat: null, pay: dir === 'out' ? pr.lastPay || null : null,
        wallet: dir === 'out' && pr.lastPay && pr.lastPay !== 'dinheiro' ? pr.lastWallet || null : null,
        ess: null, parcelas: 1, desc: '', date: today() };
    }

    function vLancar() {
      const f = S.f;
      const catObj = f.cat ? M.cat(f.cat) : null;
      const ess = f.ess ?? (catObj ? catObj.ess : null);
      const cards = wallets('cartao'), contas = wallets('conta');
      const missing = !f.cents ? 'Digite o valor' : !f.cat ? 'Escolha a categoria' : f.dir === 'out' && !f.pay ? 'Escolha a forma de pagamento' : '';
      const keys = [['1', '2', '3', '+10'], ['4', '5', '6', '+20'], ['7', '8', '9', '+50'], ['00', '0', 'del', '+100']];
      const walletChips = (list) => btns('fwallet', list.map((w) => [w.id, esc(w.name)]), f.wallet);
      let paySec = '';
      if (f.dir === 'out') {
        paySec = `<section class="card"><h3>Forma de pagamento</h3>
          <div class="chips">${btns('fpay', M.PAYS.map((p) => [p.id, `${p.emo} ${p.nome}`]), f.pay)}</div>
          ${f.pay === 'credito' ? `
            <label class="lbl">Qual cartão?</label>
            ${cards.length ? `<div class="chips">${walletChips(cards)}</div>` : ''}
            <button class="link" data-action="newWallet" data-kind="cartao" data-ret="lancar">＋ Cadastrar cartão</button>
            <label class="lbl">Parcelas</label>
            <div class="stepper"><button class="round" data-action="fparc" data-d="-1" aria-label="Menos parcelas">−</button>
              <b>${f.parcelas}x</b><button class="round" data-action="fparc" data-d="1" aria-label="Mais parcelas">+</button>
              ${f.parcelas > 1 && f.cents ? `<span class="small">de ${brl(Math.round(f.cents / f.parcelas))}</span>` : ''}</div>`
          : (f.pay === 'pix' || f.pay === 'debito') && !simple() ? `
            <label class="lbl">De qual conta? <span class="tiny">(opcional)</span></label>
            ${contas.length ? `<div class="chips">${walletChips(contas)}</div>` : ''}
            <button class="link" data-action="newWallet" data-kind="conta" data-ret="lancar">＋ Cadastrar conta</button>` : ''}
        </section>
        <section class="card"><h3>Era essencial?</h3>
          <div class="seg">${btns('fess', [['1', 'Sim, essencial'], ['0', 'Não essencial']], ess === null ? '' : ess ? '1' : '0', '')}</div>
          <p class="tiny">${catObj ? `Sugestão pela categoria: ${catObj.ess ? 'essencial' : 'não essencial'}. Pode trocar.` : 'Escolha a categoria que eu sugiro.'}</p>
        </section>`;
      } else if (simple()) {
        paySec = '';
      } else {
        paySec = `<section class="card"><h3>Entrou em qual conta? <span class="tiny">(opcional)</span></h3>
          ${contas.length ? `<div class="chips">${walletChips(contas)}</div>` : ''}
          <button class="link" data-action="newWallet" data-kind="conta" data-ret="lancar">＋ Cadastrar conta</button></section>`;
      }
      return `<div class="page form-page">
        <header class="topbar"><button class="icon-btn" data-action="lancBack">‹ Voltar</button>
          <div class="who"><b>${f.id ? 'Editar' : 'Novo'} ${f.dir === 'out' ? 'gasto' : 'receita'}</b>${X.inAdm() ? `<small class="adm-tag">${esc(X.ledgerName())}</small>` : ''}</div></header>
        <main class="content">
          ${f.id ? '' : `<div class="seg">${btns('fdir', [['out', 'Gasto'], ['in', 'Receita']], f.dir, '')}</div>`}
          <section class="amount ${f.dir}">
            <span class="amt">${brl(f.cents)}</span>
            ${f.cents ? '<button class="link" data-action="nclear">limpar</button>' : '<span class="tiny">Digite o valor ou use os botões +</span>'}
          </section>
          <div class="numpad">${keys.flat().map((k) => k === 'del'
            ? '<button class="nk ghost" data-action="nk" data-k="del" aria-label="Apagar">⌫</button>'
            : `<button class="nk ${k[0] === '+' ? 'plus' : ''}" data-action="nk" data-k="${k}">${k}</button>`).join('')}</div>
          <section class="card"><h3>Categoria</h3>
            <div class="cat-grid">${M.cats(f.dir).map((c) => `<button class="cat-chip ${f.cat === c.id ? 'on' : ''}" data-action="fcat" data-v="${esc(c.id)}"><span class="emo" aria-hidden="true">${esc(c.emo)}</span>${esc(c.nome)}</button>`).join('')}
              <button class="cat-chip new" data-action="newCat" data-ret="lancar"><span class="emo" aria-hidden="true">＋</span>Nova categoria</button></div>
            ${(() => { if (!f.cat) return ''; const its = planItems(f.dir, f.cat, (f.date || today()).slice(0, 7)); if (!its.length) return '';
              const cur = f.item === undefined ? (itemOf(f, its) || {}).name || '' : f.item || '';
              return `<label class="lbl">De qual item do planejamento?</label><div class="chips">${its.map((it) => `<button class="chip ${nk(cur) === nk(it.name) ? 'on' : ''}" data-action="fitem" data-v="${esc(it.name)}">${esc(it.name)}</button>`).join('')}
                <button class="chip ${cur ? '' : 'on'}" data-action="fitem" data-v="">Outro / nenhum</button></div>`; })()}
          </section>
          ${paySec}
          <section class="card"><h3>Detalhes</h3>
            <label class="lbl" for="fdesc">Descrição <span class="tiny">(opcional)</span></label>
            <input class="field" id="fdesc" maxlength="60" value="${esc(f.desc)}" placeholder="${f.dir === 'out' ? 'Ex.: compra do mês' : 'Ex.: salário de novembro'}">
            ${simple() && !S.fShowDate && f.date === today() ? `<p class="small">📅 Data: <b>hoje</b> · <button class="link" data-action="fShowDate">foi em outro dia?</button></p>` : `<label class="lbl">Data</label>
            <div class="chips">${btns('fdate', [[today(), 'Hoje'], [M.ymd(new Date(Date.now() - 86400000)), 'Ontem']], f.date)}
              <input type="date" class="field date" id="fdate" value="${esc(f.date)}" aria-label="Outra data"></div>`}
          </section>
          <button class="btn primary wide big-save" data-action="fsave" ${missing ? 'disabled' : ''}>Salvar</button>
          ${missing ? `<p class="tiny center-t">${missing}</p>` : ''}
          ${f.id ? '<button class="btn danger-outline wide" data-action="fdel">Apagar lançamento</button>' : ''}
        </main></div>`;
    }

    /* ---------- extrato ---------- */
    function vExtrato() {
      const all = monthTx();
      const outL = all.filter((r) => r.dir === 'out');
      const out = M.sum(outL), inn = M.sum(all.filter((r) => r.dir === 'in'));
      const ess = M.sum(outL.filter((r) => r.ess !== false));
      const filt = S.xfilter || 'todos';
      const xpay = S.xpay || '';
      const xcat = S.xcat || '';
      const xitem = xcat ? S.xitem || '' : '';
      const itsX = xitem ? planItems('out', xcat, M.mkey(S.month)).concat(planItems('in', xcat, M.mkey(S.month))) : [];
      const list = all.filter((r) => (filt === 'todos' || (filt === 'out' ? r.dir === 'out' : r.dir === 'in')) && (!xpay || r.pay === xpay) && (!xcat || r.cat === xcat)
        && (!xitem || (xitem === '_sem' ? !itemOf(r, itsX) : (itemOf(r, itsX) || {}).name === xitem))).sort(sortTx);
      const byPay = M.PAYS.map((p) => ({ ...p, total: M.sum(outL.filter((r) => r.pay === p.id)) }));
      const groups = [];
      list.forEach((r) => { const g = groups[groups.length - 1]; if (g && g.date === r.date) g.items.push(r); else groups.push({ date: r.date, items: [r] }); });
      return `<div class="page">
        <header class="topbar"><div class="who"><small>Extrato</small><b>${esc(X.ledgerName())}</b></div></header>
        <main class="content">
          ${X.desktopWarn()}
          ${X.ledgerBar()}
          ${xTabs('extrato')}
          ${monthNav()}
          ${(() => { const sc = saidaConta(M.mkey(S.month)); const sob = inn - sc.total;
            return `<section class="sum3">
            <div><small>Entrou</small><b class="pos">${brl(inn)}</b></div>
            <div><small>Saiu da conta</small><b class="neg">${brl(sc.total)}</b></div>
            <div class="${sob < 0 ? 'neg-box' : ''}"><small>${balanceLabel(sob)}</small><b class="${sob < 0 ? 'neg' : ''}">${brl(sob)}</b></div>
          </section>
          <p class="small center-t">🛒 Gastos do mês (compras, inclusive no cartão): <b>${brl(out)}</b>${sc.fats.length ? ` · 💳 faturas pagas: <b>${brl(sc.fats.reduce((a, f) => a + f.cents, 0))}</b>` : ''}</p>`; })()}
          ${out ? `<section class="card">
            <div class="essbar" role="img" aria-label="Essencial ${Math.round(ess / out * 100)}%"><div style="width:${(ess / out * 100).toFixed(1)}%"></div></div>
            <div class="ess-legend"><span><i class="k ess"></i>Essencial <b>${brl(ess)}</b></span><span><i class="k"></i>Não essencial <b>${brl(out - ess)}</b></span></div>
          </section>` : ''}
          <button class="link" data-action="goPlan">📊 Ver orçamento (esperado × real)</button>
          ${(() => { const fs = saidaConta(M.mkey(S.month)).fats; if (!fs.length) return '';
            return `<section class="card"><h3>💳 Faturas pagas neste mês</h3>${fs.map((f) => `<button class="w-row" data-action="openFatura" data-id="${esc(f.wallet)}" data-k="${f.key}"><span class="w-ico">💳</span>
              <span class="tx-mid"><b>Fatura ${esc(f.name)}</b><small>de ${M.monthName(f.key).toLowerCase()} · paga ${M.shortDate(new Date(f.paidAt))}</small></span>${f.cents ? `<b class="neg">−${brl(f.cents)}</b>` : '<small class="neg">sem valor: toque e corrija</small>'}</button>`).join('')}
              <p class="tiny">Contam em "Saiu da conta", não nos gastos (as compras já estão lá).</p></section>`; })()}
          ${out ? `<section class="card"><h3>Gastos por forma de pagamento</h3>
            <div class="pay-grid">${byPay.map((p) => `<button class="pay-box ${xpay === p.id ? 'on' : ''}" data-action="xpay" data-v="${p.id}" aria-pressed="${xpay === p.id}">
              <span>${p.emo} ${p.nome}</span><b>${brl(p.total)}</b></button>`).join('')}</div>
            ${xpay ? `<button class="link" data-action="xpay" data-v="">Mostrar todas as formas</button>` : '<p class="tiny">Toque numa forma pra ver só os gastos dela.</p>'}
          </section>` : ''}
          <div class="chips">${btns('xfilter', [['todos', 'Tudo'], ['out', 'Gastos'], ['in', 'Receitas']], filt)}</div>
          ${xpay ? `<p class="small">Mostrando só gastos em <b>${M.pay(xpay).nome}</b>: ${brl(M.sum(list))}</p>` : ''}
          ${xcat ? `<div class="cat-filter"><span>${esc(M.cat(xcat).emo)} <b>${esc(M.cat(xcat).nome)}</b>${S.xitem ? ` › <b>${esc(S.xitem === '_sem' ? 'Sem item' : S.xitem)}</b>` : ''}: ${list.length} lançamento(s) · ${brl(M.sum(list))}</span><button class="chip sm" data-action="xcat" data-v="">✕ Todas as categorias</button></div>
            ${(() => { const its = planItems(M.cat(xcat).dir || 'out', xcat, M.mkey(S.month)).concat(planItems('in', xcat, M.mkey(S.month))); if (!its.length) return '';
              return `<div class="chips">${btns('xitem', [['', 'Todos os itens'], ...its.map((it) => [it.name, it.name]), ['_sem', 'Sem item']], S.xitem || '')}</div>`; })()}` : ''}
          ${groups.length ? groups.map((g) => `<section class="day"><h4>${M.dayLabel(g.date)}</h4><div class="tx-list">${g.items.map(txRow).join('')}</div></section>`).join('')
            : `<section class="card"><p class="empty">Nenhum lançamento ${filt === 'in' ? 'de receita ' : filt === 'out' ? 'de gasto ' : ''}neste mês.</p></section>`}
        </main>${X.nav('extrato')}</div>`;
    }

    /* ---------- carteira (contas e cartões) ---------- */
    function vCarteira() {
      const mt = monthTx();
      const used = (id) => M.sum(mt.filter((r) => r.wallet === id && r.dir === 'out'));
      const row = (w) => `<button class="w-row" data-action="openWallet" data-id="${esc(w.id)}">
        <span class="w-ico" aria-hidden="true">${w.kind === 'cartao' ? '💳' : '🏦'}</span>
        <span class="tx-mid"><b>${esc(w.name)}</b><small>${w.kind === 'cartao'
          ? (() => { const f = nextFatura(w); return f ? `${fatLabel(f.key)}: ${brl(f.total)} · ${f.st.label.toLowerCase()}` : `Fecha dia ${w.closeDay} · vence dia ${w.dueDay}`; })() + (w.limit ? ` · limite ${brl(w.limit)}` : '')
          : `Conta${used(w.id) ? ` · saiu ${brl(used(w.id))} no mês` : ''}`}</small></span>
        <span class="chev" aria-hidden="true">›</span></button>`;
      const contas = wallets('conta'), cards = wallets('cartao');
      return `<div class="page">
        <header class="topbar"><div class="who"><small>Carteira</small><b>${esc(X.ledgerName())}</b></div></header>
        <main class="content">
          ${X.ledgerBar()}
          <p class="small">São só nomes pra organizar seus lançamentos. O app <b>nunca</b> se conecta ao banco.</p>
          <div class="add-row add-top"><button class="btn primary" data-action="newWallet" data-kind="conta">＋ Conta</button><button class="btn primary" data-action="newWallet" data-kind="cartao">＋ Cartão</button></div>
          <section class="card"><h3>Contas</h3>
            ${contas.length ? contas.map(row).join('') : '<p class="empty">Nenhuma conta ainda. Ex.: Conta Nubank, Poupança Caixa.</p>'}
</section>
          <section class="card"><h3>Cartões de crédito</h3>
            ${cards.length ? cards.map(row).join('') : '<p class="empty">Nenhum cartão ainda.</p>'}
            ${(() => { const wl = cards.filter((w) => w.limit); if (!wl.length || simple()) return '';
              const tot = wl.reduce((a, w) => a + w.limit, 0), meta = S.cur.prefs.limitGoal || 0;
              const ups = wl.flatMap((w) => (w.limitHist || []).slice(1).map((h, i) => ({ w, h, prev: w.limitHist[i] }))).filter((u) => u.h.cents > u.prev.cents).sort((a, b) => b.h.date.localeCompare(a.h.date));
              return `<div class="lim-box"><div class="bud-top"><span><b>Limite total</b> <small>(${wl.length} de ${cards.length} cartões)</small></span><b>${brl(tot)}</b></div>
                ${meta ? `<div class="bud-row ${tot >= meta ? 'ok' : ''}"><div class="bud-bar"><div style="width:${Math.min(100, Math.round(tot / meta * 100))}%"></div></div></div><small class="bud-note">Meta: ${brl(meta)} · ${tot >= meta ? 'bateu! 🎉' : `faltam ${brl(meta - tot)}`}</small>` : ''}
                ${ups.length ? `<small class="bud-note">Último aumento: ${esc(ups[0].w.name)} +${brl(ups[0].h.cents - ups[0].prev.cents)} em ${M.shortDate(M.parse(ups[0].h.date))}</small>` : ''}
                <button class="link" data-action="limGoal">${meta ? 'mudar meta de limite' : '🎯 definir uma meta de limite'}</button></div>`; })()}
</section>
          <section class="card"><h3>Formas de pagamento <span class="tiny">· ${X.monthLabel(S.month).split(' de ')[0].toLowerCase()}</span></h3>
            ${M.PAYS.map((p) => `<button class="w-row" data-action="payGo" data-v="${p.id}"><span class="w-ico" aria-hidden="true">${p.emo}</span>
              <span class="tx-mid"><b>${p.nome}</b><small>${mt.filter((r) => r.pay === p.id && r.dir === 'out').length} gasto(s) no mês</small></span>
              <span class="fat-r"><b>${brl(M.sum(mt.filter((r) => r.pay === p.id && r.dir === 'out')))}</b></span><span class="chev">›</span></button>`).join('')}
          </section>
        </main>${X.nav('carteira')}</div>`;
    }

    function vWallet() {
      const w = S.w;
      const days = Array.from({ length: 31 }, (_, i) => i + 1);
      const sel = (id, v) => `<select class="field" id="${id}">${days.map((d) => `<option value="${d}" ${Number(v) === d ? 'selected' : ''}>Dia ${d}</option>`).join('')}</select>`;
      return `<div class="page form-page">
        <header class="topbar"><button class="icon-btn" data-action="wBack">‹ Voltar</button>
          <div class="who"><b>${w.id ? 'Editar' : 'Novo'} ${w.kind === 'cartao' ? 'cartão' : 'conta'}</b></div></header>
        <main class="content">
          ${w.id ? '' : `<div class="seg">${btns('wkind', [['conta', '🏦 Conta'], ['cartao', '💳 Cartão de crédito']], w.kind, '')}</div>`}
          <section class="card">
            <label class="lbl" for="wname">Nome</label>
            <input class="field" id="wname" maxlength="30" value="${esc(w.name)}" placeholder="${w.kind === 'cartao' ? 'Ex.: Cartão Nubank' : 'Ex.: Conta Nubank'}">
            <div class="chips sugs">${M.BANCOS.map((b) => `<button class="chip sm" data-action="wsug" data-v="${esc(b)}">${esc(b)}</button>`).join('')}</div>
            ${w.kind === 'cartao' ? `
              <div class="two">
                <div><label class="lbl" for="wclose">Fecha no</label>${sel('wclose', w.closeDay)}</div>
                <div><label class="lbl" for="wdue">Vence no</label>${sel('wdue', w.dueDay)}</div>
              </div>
              ${simple() ? '' : `<label class="lbl" for="wlimit">Limite do cartão <span class="tiny">(opcional)</span></label>
              <input class="field money" id="wlimit" inputmode="decimal" placeholder="Ex.: 4.300,00" value="${w.limit ? (w.limit / 100).toFixed(2).replace('.', ',') : ''}">
              <p class="tiny">Quando o banco aumentar, é só mudar aqui: o app guarda o histórico.</p>`}
              <p class="tiny">Compras feitas depois do fechamento entram na fatura seguinte.</p>` : ''}
          </section>
          <button class="btn primary wide big-save" data-action="wsave">Salvar</button>
          ${w.id ? '<button class="btn danger-outline wide" data-action="wdel">Apagar</button>' : ''}
        </main></div>`;
    }

    function vFatura(w) {
      // padrão: a fatura que já fechou e vence agora (mesmo sem compras lançadas), senão a aberta
      const closedDue = (() => { const k = M.addMonths(openKey(w), -1); if (paidRec(w, k)) return null;
        const due = M.faturaDates(k, w.closeDay, w.dueDay).due; return (M.parse(today()) - due) / 86400000 <= 10 ? k : null; })();
      const key = S.fk || (nextFatura(w) || {}).key || closedDue || openKey(w);
      S.fk = key;
      const items = faturaItems(w, key);
      const total = M.sum(items);
      const ess = M.sum(items.filter((i) => i.ess === true)), noEss = M.sum(items.filter((i) => i.ess === false));
      const st = faturaStatus(w, key);
      const paid = paidRec(w, key);
      const row = (it) => {
        const r = it.rec;
        const c = it.kind === 'tx' ? M.cat(r.cat) : { emo: r.type === 'cardinst' ? '🧾' : '📌', nome: '' };
        const title = it.kind === 'tx' ? (r.desc || c.nome) : (r.desc || (r.type === 'cardinst' ? 'Parcelamento' : 'Valor que já estava na fatura'));
        const sub = [it.label, it.kind === 'tx' ? `comprado ${M.dayLabel(r.date).toLowerCase()}` : '', it.ess === false ? 'não essencial' : ''].filter(Boolean).join(' · ');
        return `<button class="tx-row" data-action="${it.kind === 'tx' ? 'editTx' : 'editPrev'}" data-id="${esc(r.id)}">
          <span class="tx-emo" aria-hidden="true">${esc(c.emo)}</span>
          <span class="tx-mid"><b>${esc(title)}</b><small>${esc(sub)}</small></span>
          <span class="tx-amt out">${brl(it.cents)}</span></button>`;
      };
      return `<div class="page">
        <header class="topbar"><button class="icon-btn" data-action="wdBack">‹ Voltar</button>
          <div class="who"><b>${esc(w.name)}</b><small>Fecha dia ${w.closeDay} · vence dia ${w.dueDay}</small></div>
          <button class="icon-btn" data-action="editWallet" data-id="${esc(w.id)}">Editar</button></header>
        <main class="content">
          <section class="month-nav">
            <button class="round" data-action="fk" data-d="-1" aria-label="Fatura anterior">‹</button>
            <b>${fatLabel(key)}</b>
            <button class="round" data-action="fk" data-d="1" aria-label="Próxima fatura">›</button></section>
          <section class="card total fat st-bg-${st.id}">
            <span class="st st-${st.id}">${st.label}</span>
            <strong>${brl(total)}</strong>
            <span class="sub">Fecha ${M.shortDate(st.close)} · vence ${M.shortDate(st.due)}</span>
          </section>
          ${total ? `<section class="card">
            <div class="essbar"><div style="width:${(ess / total * 100).toFixed(1)}%"></div></div>
            <div class="ess-legend"><span><i class="k ess"></i>Essencial <b>${brl(ess)}</b></span><span><i class="k"></i>Não essencial <b>${brl(noEss)}</b></span></div>
            ${total - ess - noEss ? `<p class="tiny">Sem etiqueta (valores antigos): ${brl(total - ess - noEss)}</p>` : ''}
          </section>` : ''}
          <section class="card"><h3>O que tem nessa fatura</h3>
            ${items.length ? `<div class="tx-list">${items.map(row).join('')}</div>` : '<p class="empty">Nada nesta fatura.</p>'}
          </section>
          ${paid
            ? `<p class="small center-t">Paga em ${new Date(paid.paidAt).toLocaleDateString('pt-BR')}: <b>${paid.cents ? brl(paid.cents) : 'valor não informado'}</b> · <button class="link" data-action="fpEdit">✏️ corrigir valor ou mês</button></p><button class="btn wide" data-action="fpaid">Desmarcar pagamento</button>`
            : '<button class="btn primary wide big-save" data-action="fpaid">✓ Paguei essa fatura</button>'}
          <button class="btn wide" data-action="novoWallet" data-id="${esc(w.id)}">＋ Lançar compra neste cartão</button>
          <button class="btn wide" data-action="newPrev" data-id="${esc(w.id)}">＋ Já tinha coisa nesse cartão?</button>
          <p class="tiny">"Já tinha coisa" serve pra colocar o valor que já estava na fatura e os parcelamentos que você já pagava antes de usar o app, sem precisar digitar compra por compra.</p>
        </main>${X.nav('carteira')}</div>`;
    }

    // "Já tinha coisa no cartão": valor anterior da fatura ou parcelamento em andamento
    function vPrev() {
      const c = S.cp;
      const w = S.recs.find((r) => r.id === c.wallet) || {};
      const ok = openKey(w);
      const keys = [M.addMonths(ok, -1), ok];
      return `<div class="page form-page">
        <header class="topbar"><button class="icon-btn" data-action="cpBack">‹ Voltar</button>
          <div class="who"><b>${esc(w.name || 'Cartão')}</b><small>O que já existia no cartão</small></div></header>
        <main class="content">
          ${c.id ? '' : `<div class="seg">${btns('cpkind', [['cardopen', 'Valor na fatura'], ['cardinst', 'Parcelamento']], c.kind, '')}</div>`}
          <section class="card">
            ${c.kind === 'cardopen'
              ? `<p class="small">O total que já estava na fatura antes de você começar a anotar aqui (olhe no app do banco).</p>
                 <label class="lbl" for="cpval">Valor</label><input class="field money" id="cpval" inputmode="decimal" placeholder="Ex.: 850,00" value="${c.cents ? (c.cents / 100).toFixed(2).replace('.', ',') : ''}">`
              : `<label class="lbl" for="cpdesc">O que é?</label><input class="field" id="cpdesc" maxlength="40" placeholder="Ex.: Geladeira" value="${esc(c.desc)}">
                 <label class="lbl" for="cpval">Valor de cada parcela</label><input class="field money" id="cpval" inputmode="decimal" placeholder="Ex.: 200,00" value="${c.cents ? (c.cents / 100).toFixed(2).replace('.', ',') : ''}">
                 <div class="two">
                   <div><label class="lbl" for="cpnext">Parcela que vem nessa fatura</label><input class="field" id="cpnext" type="number" inputmode="numeric" min="1" max="99" value="${c.next || ''}" placeholder="Ex.: 4"></div>
                   <div><label class="lbl" for="cptot">De quantas?</label><input class="field" id="cptot" type="number" inputmode="numeric" min="1" max="99" value="${c.total || ''}" placeholder="Ex.: 10"></div>
                 </div>`}
            <label class="lbl">Em qual fatura?</label>
            <div class="chips">${btns('cpkey', keys.map((k) => [k, `${fatLabel(k)}${k === ok ? ' (aberta)' : ''}`]), c.key)}</div>
            <label class="lbl">Era essencial?</label>
            <div class="seg">${btns('cpess', [['1', 'Sim'], ['0', 'Não'], ['', 'Não sei']], c.ess === null || c.ess === undefined ? '' : c.ess ? '1' : '0', '')}</div>
          </section>
          <button class="btn primary wide big-save" data-action="cpsave">Salvar</button>
          ${c.id ? '<button class="btn danger-outline wide" data-action="cpdel">Apagar</button>' : ''}
        </main></div>`;
    }

    function vOrcamento() {
      const key = M.mkey(S.month);
      const bd = budget(key);
      const sobraP = bd.planIn - bd.planOut, sobraR = bd.realIn - bd.realOut;
      const line = (label, p, r, cls) => `<div class="cmp-row ${cls || ''}"><span>${label}</span><b>${brl(p)}</b><b>${brl(r)}</b></div>`;
      return `<div class="page">
        <header class="topbar"><button class="icon-btn" data-action="tab" data-v="home">‹ Início</button>
          <div class="who"><b>Orçamento do mês</b><small>${esc(X.ledgerName())}</small></div>
          <button class="icon-btn" data-action="planEdit">Editar</button></header>
        <main class="content">
          ${X.ledgerBar()}
          ${monthNav()}
          ${!bd.has ? `<section class="card plan-cta"><p>Você ainda não planejou. Diga quanto espera gastar e receber em cada categoria.</p>
            <button class="btn primary wide" data-action="planEdit">Planejar</button></section>` : ''}
          ${bd.inherited ? `<p class="tiny">Usando o planejamento feito em ${M.monthName(bd.inherited)}. Se editar, vale deste mês em diante.</p>` : ''}
          <section class="card cmp">
            <div class="cmp-row head"><span></span><span>Esperado</span><span>Real</span></div>
            ${line('Entradas', bd.planIn, bd.realIn)}
            ${line('Gastos', bd.planOut, bd.realOut, bd.planOut && bd.realOut > bd.planOut ? 'bad' : '')}
            ${line('Sobra', sobraP, sobraR, sobraR < 0 ? 'bad' : 'good')}
          </section>
          <section class="card"><h3>Gastos por categoria</h3>
            ${bd.out.length ? bd.out.map((r) => budgetRow(r, false)).join('') : '<p class="empty">Nada planejado nem gasto ainda.</p>'}</section>
          <section class="card"><h3>Entradas</h3>
            ${bd.inn.length ? bd.inn.map((r) => budgetRow(r, true)).join('') : '<p class="empty">Nada planejado nem recebido ainda.</p>'}</section>
          <button class="btn wide" data-action="planEdit">✏️ Editar planejamento</button>
        </main>${X.nav('home')}</div>`;
    }

    function vPlanEdit() {
      const pe = S.pe;
      const prevKey = M.addMonths(pe.key, -1);
      const prev = budget(prevKey);
      const prevOf = (list, cat) => (list.find((r) => r.cat === cat) || {}).real || 0;
      const billsBy = {};
      bills().filter((b) => b.payer !== 'outro').forEach((b) => { billsBy[b.cat] = (billsBy[b.cat] || 0) + myPart(b, b.kind === 'fixa' ? b.cents : billAvg(b, pe.key)); });
      const val = (c) => c ? (c / 100).toFixed(2).replace('.', ',') : '';
      const row = (dir, c) => {
        const cur = (dir === 'out' ? pe.out : pe.in)[c.id] || 0;
        const ik = (dir === 'in' ? 'in:' : '') + c.id;
        const items = pe.items[ik];
        if (items) {
          const sum = items.reduce((a, it) => a + (it.cents || 0), 0);
          return `<div class="pe-group"><div class="pe-row"><label><span>${esc(c.emo)} ${esc(c.nome)}</span><small>detalhado em ${items.length} item(ns)</small></label><b class="pe-sum">${brl(sum)}</b></div>
            ${items.map((it, i) => `<div class="pe-item"><input class="field" data-it="${esc(ik)}" data-i="${i}" data-k="name" maxlength="30" value="${esc(it.name)}" placeholder="${dir === 'in' ? 'Ex.: Salário' : 'Ex.: Aluguel'}">
              <input class="field money sm" data-it="${esc(ik)}" data-i="${i}" data-k="cents" inputmode="decimal" placeholder="0,00" value="${val(it.cents)}">
              <button class="icon-btn x" data-action="peItemDel" data-cat="${esc(ik)}" data-i="${i}" aria-label="Tirar item">✕</button></div>`).join('')}
            <div class="row"><button class="link" data-action="peItemAdd" data-cat="${esc(ik)}">＋ item</button><button class="link" data-action="peUndetail" data-cat="${esc(ik)}" data-dir="${dir}">usar valor único</button></div></div>`;
        }
        const hint = [prevOf(dir === 'out' ? prev.out : prev.inn, c.id) ? `mês passado ${brl(prevOf(dir === 'out' ? prev.out : prev.inn, c.id))}` : '',
          dir === 'out' && billsBy[c.id] ? `contas fixas ${brl(billsBy[c.id])}` : ''].filter(Boolean).join(' · ');
        return `<div class="pe-row"><label for="pe-${dir}-${esc(c.id)}"><span>${esc(c.emo)} ${esc(c.nome)}</span>${hint ? `<small>${hint}</small>` : ''}
            <button class="link tiny-link" data-action="peDetail" data-cat="${esc(ik)}">detalhar em itens</button></label>
          <input class="field money sm" id="pe-${dir}-${esc(c.id)}" data-dir="${dir}" data-cat="${esc(c.id)}" inputmode="decimal" placeholder="0,00" value="${val(cur)}"></div>`;
      };
      return `<div class="page form-page">
        <header class="topbar"><button class="icon-btn" data-action="peBack">‹ Voltar</button>
          <div class="who"><b>Planejar ${M.monthName(pe.key)}</b><small>${esc(X.ledgerName())}</small></div></header>
        <main class="content">
          <p class="small">Coloque quanto <b>espera</b> em cada categoria. Deixe em branco o que não quiser acompanhar. Vale pra ${M.monthName(pe.key)} e pros próximos meses, até você mudar.</p>
          ${Object.keys(billsBy).length ? '<button class="btn wide" data-action="peBills">Preencher com as contas fixas</button>' : ''}
          ${prev.realOut || prev.realIn ? '<button class="btn wide" data-action="pePrev">Copiar o que foi real no mês passado</button>' : ''}
          <section class="card"><h3>Entradas esperadas</h3>${M.cats('in').map((c) => row('in', c)).join('')}</section>
          <section class="card"><h3>Gastos esperados</h3>${M.cats('out').map((c) => row('out', c)).join('')}</section>
          <button class="btn primary wide big-save" data-action="peSave">Salvar planejamento</button>
        </main></div>`;
    }
    function readPE() {
      if (!S.pe) return;
      document.querySelectorAll('.pe-item input').forEach((i) => {
        const it = (S.pe.items[i.dataset.it] || [])[Number(i.dataset.i)]; if (!it) return;
        if (i.dataset.k === 'name') it.name = i.value; else it.cents = M.parseBRL(i.value);
      });
      Object.entries(S.pe.items).forEach(([k, items]) => {
        const isIn = k.startsWith('in:'), cat = isIn ? k.slice(3) : k, tgt = isIn ? S.pe.in : S.pe.out;
        const sum = items.reduce((a, it) => a + (it.cents || 0), 0); if (sum) tgt[cat] = sum; else delete tgt[cat];
      });
      document.querySelectorAll('.pe-row input[data-cat]').forEach((i) => {
        const v = M.parseBRL(i.value);
        const o = i.dataset.dir === 'out' ? S.pe.out : S.pe.in;
        if (v) o[i.dataset.cat] = v; else delete o[i.dataset.cat];
      });
    }

    const xTabs = (on) => `<div class="seg">${[['extrato', '☰ Lançamentos'], ['resumo', '📈 Resumo e gráficos']].map(([v, l]) =>
      `<button class="${on === v ? 'on' : ''}" data-action="tab" data-v="${v}">${l}</button>`).join('')}</div>`;

    /* ---------- resumo e gráficos (Fase 2) ---------- */
    function totalsOf(key) {
      const tx = txIn(key);
      const outL = tx.filter((r) => r.dir === 'out');
      const byCat = {};
      outL.forEach((r) => { byCat[r.cat] = (byCat[r.cat] || 0) + r.cents; });
      return { n: tx.length, inn: M.sum(tx.filter((r) => r.dir === 'in')), out: M.sum(outL), ess: M.sum(outL.filter((r) => r.ess !== false)), byCat };
    }
    // Contas do mês (as minhas) e faturas: pagas em dia, com atraso ou pendentes vencidas
    function punctuality(key) {
      const t = M.parse(today());
      const res = { ok: 0, late: 0, pend: 0 };
      bills().filter((b) => b.payer !== 'outro' && (b.startKey || '0000-00') <= key).forEach((b) => {
        const i = billInst(b, key);
        if (i.bp && i.bp.paidAt) { const pd = M.parse(M.ymd(new Date(i.bp.paidAt))); res[pd <= i.due ? 'ok' : 'late'] += i.mine; }
        else if (i.due < t) res.pend += i.mine;
      });
      wallets('cartao').forEach((w) => {
        const tot = M.sum(faturaItems(w, key)); if (!tot) return;
        const fs = faturaStatus(w, key); const pr = paidRec(w, key);
        if (pr) { const pd = M.parse(M.ymd(new Date(pr.paidAt))); res[pd <= fs.due ? 'ok' : 'late'] += tot; }
        else if (fs.due < t) res.pend += tot;
      });
      return res;
    }
    function vResumo() {
      const key = M.mkey(S.month);
      const m = totalsOf(key), prev = totalsOf(M.addMonths(key, -1));
      const keys6 = Array.from({ length: 6 }, (_, i) => M.addMonths(key, i - 5));
      const lab = (k) => M.monthName(k).slice(0, 3);
      const cats = Object.entries(m.byCat).sort((a, b) => b[1] - a[1]);
      const top = cats.slice(0, 7), rest = cats.slice(7).reduce((a, [, v]) => a + v, 0);
      const slices = top.map(([cat, v], i) => ({ cat, label: M.cat(cat).nome, emo: M.cat(cat).emo, value: v, color: Charts.COLORS[i] }));
      if (rest) slices.push({ cat: '_outros', label: 'Outras', emo: '…', value: rest, color: 'var(--s8)' });
      slices.forEach((x) => { x.tip = `${brl(x.value)} (${Math.round(x.value / m.out * 100)}%)`; });
      const diff = m.out - prev.out;
      const pctDiff = prev.out ? Math.round(diff / prev.out * 100) : null;
      const vars = bills().filter((b) => b.kind === 'variavel');
      const vsel = vars.find((b) => b.id === S.varSel) || vars[0];
      const punct = keys6.map((k) => ({ label: lab(k), current: k === key, ...punctuality(k) }));
      const pNow = punct[punct.length - 1];
      return `<div class="page">
        <header class="topbar"><div class="who"><small>Resumo</small><b>${esc(X.ledgerName())}</b></div></header>
        <main class="content viz-root">
          ${X.ledgerBar()}
          ${xTabs('resumo')}
          ${monthNav()}
          <section class="sum3">
            <div><small>Entrou</small><b class="pos">${brl(m.inn)}</b></div>
            <div><small>Saiu</small><b class="neg">${brl(m.out)}</b></div>
            <div class="${m.inn - m.out < 0 ? 'neg-box' : ''}"><small>${balanceLabel(m.inn - m.out)}</small><b class="${m.inn - m.out < 0 ? 'neg' : ''}">${brl(m.inn - m.out)}</b></div>
          </section>
          <section class="card facts">
            ${pctDiff !== null ? `<p>${diff > 0 ? '🔺' : diff < 0 ? '🔻' : '⏸️'} Gastos <b>${diff > 0 ? '+' : ''}${pctDiff}%</b> em relação a ${M.monthName(M.addMonths(key, -1))} (${diff >= 0 ? '+' : '−'}${brl(Math.abs(diff))}).</p>` : ''}
            ${m.out ? `<p>🛡️ <b>${Math.round(m.ess / m.out * 100)}%</b> dos gastos foram essenciais.</p>` : ''}
            ${cats.length ? `<p>🏆 Maior gasto: <b>${esc(M.cat(cats[0][0]).emo)} ${esc(M.cat(cats[0][0]).nome)}</b>, ${brl(cats[0][1])}.</p>` : ''}
            <p>🧾 ${m.n} lançamento(s) no mês.</p>
            <button class="link" data-action="goPlan">📊 Ver orçamento (esperado × real)</button>
            <button class="link" data-action="goRelatorio">🖨️ Relatório do mês (imprimir, PDF ou WhatsApp)</button>
          </section>
          <section class="card"><h3>Gastos por categoria</h3>
            ${slices.length ? `<div class="donut-wrap">${Charts.donut(slices, { big: Charts.brlShort(m.out), small: 'em gastos' })}</div>
              <div class="legend-list">${slices.map((x) => `<button class="lg-row" ${x.cat !== '_outros' ? `data-action="xcat" data-v="${esc(x.cat)}"` : 'disabled'}><i style="background:${x.color}"></i><span>${esc(x.emo)} ${esc(x.label)}</span><b>${brl(x.value)}</b><small>${Math.round(x.value / m.out * 100)}% ${x.cat !== '_outros' ? '›' : ''}</small></button>`).join('')}</div>
              <p class="tiny">Toque numa categoria pra ver os gastos dela.</p>`
              : '<p class="empty">Nenhum gasto neste mês.</p>'}
          </section>
          <section class="card"><h3>Entradas × gastos, mês a mês</h3>
            <div class="legend"><span><i style="background:var(--s1)"></i>Entradas</span><span><i style="background:var(--s2)"></i>Gastos</span></div>
            ${Charts.bars(keys6.map((k) => { const t = totalsOf(k); return { label: lab(k), current: k === key, inn: t.inn, out: t.out }; }),
              [{ key: 'inn', name: 'Entradas', color: 'var(--s1)' }, { key: 'out', name: 'Gastos', color: 'var(--s2)' }])}
            <p class="tiny">Toque numa coluna pra ver os valores.</p>
          </section>
          ${vars.length ? `<section class="card"><h3>Contas que mudam de valor</h3>
            <div class="chips">${btns('varSel', vars.map((b) => [b.id, `${esc(b.emo || '🧾')} ${esc(b.name)}`]), vsel.id)}</div>
            ${(() => {
              const pts = keys6.map((k) => { const bp = billPay(vsel, k); return { label: lab(k), value: bp && bp.cents ? bp.cents : null }; });
              const real = pts.filter((p) => p.value != null);
              const avg = real.length ? Math.round(real.reduce((a, p) => a + p.value, 0) / real.length) : null;
              return real.length ? Charts.line(pts, { avg }) + `<p class="tiny">Valores reais informados nos últimos 6 meses. Média: ${brl(avg)}.</p>`
                : '<p class="empty">Ainda sem valores reais. Informe em "📬 A conta chegou?" que o gráfico aparece.</p>';
            })()}</section>` : ''}
          <section class="card"><h3>Contas pagas em dia × atrasadas</h3>
            <div class="legend"><span><i style="background:var(--ok)"></i>✓ Em dia</span><span><i style="background:var(--bad)"></i>⚠ Com atraso</span><span><i style="background:var(--warn)"></i>⏳ Vencida sem pagar</span></div>
            ${punct.some((g) => g.ok || g.late || g.pend) ? Charts.stack(punct, [{ key: 'ok', name: 'Em dia', color: 'var(--ok)' }, { key: 'late', name: 'Com atraso', color: 'var(--bad)' }, { key: 'pend', name: 'Vencida sem pagar', color: 'var(--warn)' }])
              + `<p class="small">Em ${M.monthName(key)}: <b>${brl(pNow.ok)}</b> em dia · <b>${brl(pNow.late)}</b> com atraso${pNow.pend ? ` · <b>${brl(pNow.pend)}</b> vencida sem pagar` : ''}.</p>`
              : '<p class="empty">Quando você marcar contas e faturas como pagas, o histórico aparece aqui.</p>'}
          </section>
        </main>${X.nav('extrato')}</div>`;
    }

    /* ---------- caixinhas (metas) e vontade de comprar ---------- */
    const goals = (all) => S.recs.filter((r) => r.type === 'goal' && (all || !r.doneAt)).sort((a, b) => String(a.createdAt).localeCompare(String(b.createdAt)));
    const goalMoves = (id) => S.recs.filter((r) => r.type === 'goalmv' && r.goalId === id).sort((a, b) => b.date.localeCompare(a.date) || String(b.createdAt).localeCompare(String(a.createdAt)));
    const savedOf = (g) => goalMoves(g.id).reduce((a, m) => a + m.cents, 0);
    const pctOf = (g) => g.target ? Math.max(0, Math.min(100, Math.round(savedOf(g) / g.target * 100))) : 0;
    const monthsBetween = (fromKey, toKey) => (Number(toKey.slice(0, 4)) - Number(fromKey.slice(0, 4))) * 12 + Number(toKey.slice(5)) - Number(fromKey.slice(5));
    function goalPlan(g) {
      const left = Math.max(0, g.target - savedOf(g));
      const nowK = M.mkey(new Date());
      const thisMonth = goalMoves(g.id).filter((m) => m.date.slice(0, 7) === nowK).reduce((a, m) => a + m.cents, 0);
      if (!g.deadline) return { left, thisMonth, need: null, months: null, late: false };
      const months = monthsBetween(nowK, g.deadline) + 1;
      if (months < 1) return { left, thisMonth, need: null, months: 0, late: left > 0 };
      return { left, thisMonth, need: Math.ceil(left / months / 100) * 100, months, late: false };
    }
    const GOAL_EMOS = ['🛡️', '✈️', '🏖️', '🎄', '🎁', '🏠', '🚗', '📱', '🎓', '💍', '🐶', '💰'];
    const GOAL_SUG = [['Reserva de emergência', '🛡️'], ['Viagem', '✈️'], ['Natal', '🎄'], ['Celular novo', '📱'], ['Reforma da casa', '🏠']];
    const TRILHA = {
      debochado: {
        s0: 'Caixinha vazia é só cofrinho de enfeite. Bora colocar o primeiro real?',
        s1: 'Saímos do lugar! Devagar, mas saímos.',
        s25: 'Um quarto do caminho. Já dá pra se achar um pouquinho.',
        s50: 'Metade! Agora desistir seria muita falta de vergonha.',
        s75: 'Falta pouco. Nem pense em mexer nesse dinheiro.',
        s100: 'CHEGAMOS! Pode comemorar, mas sem gastar tudo de uma vez.',
        tirou: 'Tirou da caixinha, é? Tô de olho.',
        late: 'O prazo passou e a meta não. Bora ajustar o prazo ou acelerar?',
        wishNew: 'Anotado. Se daqui a 24h ainda quiser, a gente conversa.',
        wishNewNeg: 'Mês no vermelho e você pensando em comprar? Ainda bem que vai esperar 24h.',
        wishGave: 'Desistiu! Seu bolso mandou um beijo. {v} a salvo.',
        wishBuy: 'Esperou 24h e ainda quer? Então tá liberado, sem culpa.'
      },
      acolhedor: {
        s0: 'Todo caminho começa com um passinho. Que tal guardar um pouquinho hoje?',
        s1: 'Primeiro passo dado! Tô orgulhoso de você.',
        s25: 'Já foi 1/4 do caminho! Continua no seu ritmo.',
        s50: 'Metade do caminho! Você tá indo muito bem.',
        s75: 'Quase lá! Só mais um pouquinho.',
        s100: 'Meta alcançada! Que orgulho de você 💛',
        tirou: 'Tudo bem precisar. Quando der, a gente volta a guardar.',
        late: 'O prazo chegou antes da meta. Sem problema: dá pra ajustar a data.',
        wishNew: 'Combinado: espera 24h e decide com calma.',
        wishNewNeg: 'O mês tá apertado, então esperar 24h é uma ótima ideia.',
        wishGave: 'Que escolha bonita! Você guardou {v}.',
        wishBuy: 'Você pensou com calma, então pode comprar tranquila.'
      }
    };
    const tf = (k, vars) => fill((TRILHA[X.tone(S.cur)] || TRILHA.acolhedor)[k], vars || {});
    const stageOf = (p) => p >= 100 ? 's100' : p >= 75 ? 's75' : p >= 50 ? 's50' : p >= 25 ? 's25' : p > 0 ? 's1' : 's0';
    const faceOf = (mood) => Pet.face({ pet: S.cur.pet, acc: S.cur.acc, mood, label: 'Mascote' });
    // média dos gastos essenciais dos últimos meses com dados (pra sugerir a reserva)
    function essMonthly() {
      const byM = {};
      txs().filter((r) => r.dir === 'out' && (r.ess ?? M.cat(r.cat).ess)).forEach((r) => { const k = r.date.slice(0, 7); byM[k] = (byM[k] || 0) + r.cents; });
      const ks = Object.keys(byM).sort().slice(-3);
      return ks.length ? Math.round(ks.reduce((a, k) => a + byM[k], 0) / ks.length) : 0;
    }
    function trilhaSVG(p) {
      const W = 340, H = 120, x0 = 24, x1 = 316;
      const yAt = (x) => 64 + 30 * Math.sin((x - x0) / (x1 - x0) * Math.PI * 2);
      const pts = []; for (let x = x0; x <= x1; x += 4) pts.push(`${x},${yAt(x).toFixed(1)}`);
      const xp = x0 + (x1 - x0) * p / 100;
      const done = pts.filter((s) => Number(s.split(',')[0]) <= xp);
      const st = [[0, 'Início'], [25, '1/4'], [50, 'Metade'], [75, '3/4'], [100, '🏁']];
      return `<div class="trilha"><svg viewBox="0 0 ${W} ${H}" role="img" aria-label="Trilha: ${p}% da meta">
          <polyline points="${pts.join(' ')}" class="tr-path"/>
          ${done.length > 1 ? `<polyline points="${done.join(' ')}" class="tr-done"/>` : ''}
          ${st.map(([sp, l]) => { const x = x0 + (x1 - x0) * sp / 100, y = yAt(x); return `<circle cx="${x}" cy="${y.toFixed(1)}" r="7" class="tr-st ${p >= sp ? 'on' : ''}"/><text x="${x}" y="${(y + (sp === 25 || sp === 75 ? -14 : 22)).toFixed(1)}" class="tr-l">${l}</text>`; }).join('')}
        </svg><span class="tr-pet" style="left:${(xp / W * 100).toFixed(1)}%;top:${(yAt(xp) / H * 100).toFixed(1)}%">${faceOf(p >= 100 ? 'feliz' : 'normal')}</span></div>`;
    }
    function goalRow(g) {
      const s = savedOf(g), p = pctOf(g), pl = goalPlan(g);
      return `<button class="debt-row" data-action="openGoal" data-id="${esc(g.id)}">
        <div class="bud-top"><span>${esc(g.emo || '💰')} <b>${esc(g.name)}</b></span><span><b>${brl(s)}</b> <small>de ${brl(g.target)}</small></span></div>
        <div class="bud-row ${p >= 100 ? 'ok' : ''}"><div class="bud-bar"><div style="width:${p}%"></div></div></div>
        <small class="bud-note">${p}%${g.doneAt ? ' · concluída 🏁' : pl.late ? ' · prazo passou' : pl.need ? ` · guarde ${brl(pl.need)}/mês até ${M.monthName(g.deadline).toLowerCase()}/${g.deadline.slice(2, 4)}` : ' · sem prazo'}</small></button>`;
    }
    function vCaixinhas() {
      const gs = goals(), done = goals(true).filter((g) => g.doneAt);
      const total = goals(true).reduce((a, g) => a + savedOf(g), 0);
      const ws = wishes();
      const gave = ws.filter((w) => w.status === 'gaveup');
      const em = essMonthly();
      return `<div class="page">
        <header class="topbar"><button class="icon-btn" data-action="cxBack">‹ Voltar</button><div class="who"><small>Guardar dinheiro</small><b>Caixinhas</b></div></header>
        <main class="content">
          <section class="card total"><span>Guardado nas caixinhas</span><strong>${brl(total)}</strong>
            <span class="sub">${gs.length} caixinha(s) em andamento${done.length ? ` · ${done.length} concluída(s) 🏁` : ''}</span>
            ${gave.length ? `<span class="sub">🛒 Desistindo de compras você já poupou ${brl(gave.reduce((a, w) => a + w.cents, 0))}</span>` : ''}</section>
          <button class="btn primary wide add-top" data-action="newGoal">＋ Nova caixinha</button>
          ${gs.length ? `<section class="card"><h3>Em andamento</h3>${gs.map(goalRow).join('')}</section>`
            : done.length ? `<section class="card guide"><div class="guide-pet">${faceOf('feliz')}</div><div><b>Nenhuma caixinha em andamento</b><p>Já bateu ${done.length} meta(s)! Bora pra próxima?</p></div></section>`
            : `<section class="card guide"><div class="guide-pet">${faceOf('feliz')}</div><div><b>Comece pela reserva de emergência</b>
              <p>${em ? `É o dinheiro pra imprevisto. Uma boa meta é 3 meses dos seus gastos essenciais: uns <b>${brl(em * 3)}</b>.` : 'É o dinheiro pra imprevisto. Uma boa meta é guardar 3 meses dos gastos essenciais da casa.'}</p>
              <button class="btn primary" data-action="newGoal" data-sug="Reserva de emergência" data-emo="🛡️" data-target="${em * 3}">Criar reserva</button></div></section>`}
          ${done.length ? `<section class="card soft"><h3>Concluídas 🏁</h3>${done.map(goalRow).join('')}</section>` : ''}
          <button class="btn wide" data-action="goInvestir">🐱 Quanto isso poderia render?</button>
          <p class="tiny">Caixinha aqui é uma anotação: o dinheiro de verdade fica onde você guardar (poupança, caixinha do banco…). Guardar não conta como gasto.</p>
        </main>${X.nav('mais')}</div>`;
    }
    function vCaixa() {
      const g = S.recs.find((r) => r.id === S.gid && r.type === 'goal'); if (!g) return vCaixinhas();
      const s = savedOf(g), p = pctOf(g), pl = goalPlan(g);
      const fala = S.gFala || (pl.late ? tf('late') : tf(stageOf(p)));
      const mv = goalMoves(g.id);
      return `<div class="page">
        <header class="topbar"><button class="icon-btn" data-action="gBack">‹ Voltar</button><div class="who"><small>Caixinha</small><b>${esc(g.emo || '💰')} ${esc(g.name)}</b></div>
          <button class="icon-btn" data-action="editGoal">Editar</button></header>
        <main class="content">
          <section class="card">${trilhaSVG(p)}<p class="tr-fala">${esc(fala)}</p></section>
          <section class="card total"><span>${p}% da meta</span><strong>${brl(s)}</strong><span class="sub">de ${brl(g.target)} · faltam ${brl(pl.left)}</span>
            ${pl.need ? `<span class="sub">Pra chegar até ${M.monthName(g.deadline).toLowerCase()} de ${g.deadline.slice(0, 4)}: guarde <b>${brl(pl.need)}</b> por mês (${pl.months} ${pl.months > 1 ? 'meses' : 'mês'})</span>
              <span class="sub">Este mês: ${brl(pl.thisMonth)} ${pl.thisMonth >= pl.need ? '✓ já deu o do mês' : `· falta ${brl(pl.need - pl.thisMonth)}`}</span>` : ''}
            ${pl.late ? '<span class="sub">⏰ O prazo passou. Toque em Editar pra escolher uma data nova.</span>' : ''}</section>
          <div class="add-row"><button class="btn primary big-add" data-action="gMove" data-v="1">＋ Guardar</button><button class="btn big-add" data-action="gMove" data-v="-1" ${s ? '' : 'disabled'}>− Tirar</button></div>
          <section class="card"><h3>Histórico</h3>${mv.length ? mv.map((m) => `<div class="hist-row"><span>${M.shortDate(M.parse(m.date))}${m.note ? ` <small>· ${esc(m.note)}</small>` : ''}</span>
            <b class="${m.cents < 0 ? 'neg' : 'pos'}">${m.cents < 0 ? '−' : '+'}${brl(Math.abs(m.cents))}</b><button class="icon-btn x" data-action="gMoveDel" data-id="${esc(m.id)}" aria-label="Apagar movimento">✕</button></div>`).join('') : '<p class="empty">Nada guardado ainda.</p>'}</section>
        </main>${X.nav('mais')}</div>`;
    }
    function vCaixaForm() {
      const g = S.g;
      const v = (c) => c ? (c / 100).toFixed(2).replace('.', ',') : '';
      return `<div class="page form-page">
        <header class="topbar"><button class="icon-btn" data-action="gfBack">‹ Voltar</button><div class="who"><b>${g.id ? 'Editar' : 'Nova'} caixinha</b></div></header>
        <main class="content">
          ${g.id ? '' : `<div class="chips">${GOAL_SUG.map(([n, e]) => `<button class="chip" data-action="gsug" data-v="${esc(n)}" data-emo="${e}">${e} ${esc(n)}</button>`).join('')}</div>`}
          <label class="lbl" for="gname">Pra quê?</label><input class="field" id="gname" maxlength="30" value="${esc(g.name)}" placeholder="Ex.: Viagem de férias">
          <label class="lbl">Desenho</label><div class="chips emo-chips">${GOAL_EMOS.map((e) => `<button class="chip ${g.emo === e ? 'on' : ''}" data-action="gemo" data-v="${e}">${e}</button>`).join('')}</div>
          <label class="lbl" for="gtarget">Meta (quanto quer juntar)</label><input class="field money" id="gtarget" inputmode="decimal" placeholder="Ex.: 3.000,00" value="${v(g.target)}">
          <label class="lbl" for="gdead">Prazo (opcional)</label><input class="field" id="gdead" type="month" value="${esc(g.deadline || '')}" min="${M.mkey(new Date())}">
          <p class="tiny">Com prazo, o mascote calcula quanto guardar por mês.</p>
          ${g.id ? '' : `<label class="lbl" for="gstart">Já tem algo guardado pra isso? (opcional)</label><input class="field money" id="gstart" inputmode="decimal" placeholder="0,00" value="${v(g.start)}">`}
          <button class="btn primary wide big-save" data-action="gsave">Salvar</button>
          ${g.id ? '<button class="btn danger wide" data-action="gdel">Apagar caixinha</button>' : ''}
        </main></div>`;
    }
    function readG() {
      if (!S.g) return;
      const n = document.getElementById('gname'); if (n) S.g.name = n.value;
      const t = document.getElementById('gtarget'); if (t) S.g.target = M.parseBRL(t.value);
      const d = document.getElementById('gdead'); if (d) S.g.deadline = d.value || null;
      const s0 = document.getElementById('gstart'); if (s0) S.g.start = M.parseBRL(s0.value);
    }
    const snapG = (g) => JSON.stringify([g.name.trim(), g.emo, g.target, g.deadline || null, g.start || 0]);

    const WAIT_MS = 24 * 3600 * 1000;
    const wishes = () => S.recs.filter((r) => r.type === 'wish').sort((a, b) => String(b.createdAt).localeCompare(String(a.createdAt)));
    const wishReady = (w) => w.status === 'wait' && Date.now() >= new Date(w.until).getTime();
    const readyWishes = () => wishes().filter(wishReady);
    function leftLabel(w) {
      const ms = new Date(w.until).getTime() - Date.now();
      const h = Math.floor(ms / 3600000), m = Math.max(1, Math.round((ms % 3600000) / 60000));
      return h >= 1 ? `faltam ${h}h${m >= 5 && h < 6 ? String(m).padStart(2, '0') : ''}` : `faltam ${m} min`;
    }
    function vVontades() {
      const ws = wishes(), wait = ws.filter((w) => w.status === 'wait');
      const gave = ws.filter((w) => w.status === 'gaveup'), bought = ws.filter((w) => w.status === 'bought');
      const cs = M.cats('out');
      return `<div class="page">
        <header class="topbar"><button class="icon-btn" data-action="vtBack">‹ Voltar</button><div class="who"><small>Espera 24h antes de comprar</small><b>Vontade de comprar</b></div></header>
        <main class="content">
          <section class="card guide"><div class="guide-pet">${faceOf('normal')}</div><div><b>Bateu vontade?</b><p>Anota aqui e espera 24 horas. Se depois ainda quiser, compra sem culpa. Se a vontade passar, o dinheiro fica com você.</p></div></section>
          <section class="card">
            <label class="lbl" for="wname">O que você quer comprar?</label><input class="field" id="wname" maxlength="40" placeholder="Ex.: tênis novo" value="${esc((S.wf || {}).name || '')}">
            <label class="lbl" for="wval">Quanto custa?</label><input class="field money" id="wval" inputmode="decimal" placeholder="Ex.: 250,00" value="${(S.wf || {}).cents ? ((S.wf.cents) / 100).toFixed(2).replace('.', ',') : ''}">
            <label class="lbl" for="wcat">Categoria (opcional)</label><select class="field" id="wcat"><option value="">—</option>${cs.map((c) => `<option value="${esc(c.id)}" ${(S.wf || {}).cat === c.id ? 'selected' : ''}>${esc(c.emo)} ${esc(c.nome)}</option>`).join('')}</select>
            <button class="btn primary wide" data-action="wishAdd">⏳ Esperar 24h</button>
          </section>
          ${wait.length ? `<section class="card"><h3>Esperando</h3>${wait.map((w) => wishReady(w)
            ? `<div class="wish ready"><div class="bud-top"><span>🛒 <b>${esc(w.name)}</b></span><b>${brl(w.cents)}</b></div>
                <p class="small">Já passaram 24h. <b>Ainda quer?</b></p>
                <div class="wish-btns"><button class="btn primary" data-action="wishBuy" data-id="${esc(w.id)}">Ainda quero</button><button class="btn" data-action="wishGive" data-id="${esc(w.id)}">Desisti 🎉</button><button class="link" data-action="wishMore" data-id="${esc(w.id)}">esperar mais 24h</button></div></div>`
            : `<div class="wish"><div class="bud-top"><span>⏳ <b>${esc(w.name)}</b></span><b>${brl(w.cents)}</b></div>
                <small class="bud-note">${leftLabel(w)} · decide ${new Date(w.until).toLocaleString('pt-BR', { weekday: 'short', hour: '2-digit', minute: '2-digit' })}</small>
                <div class="wish-btns"><button class="link" data-action="wishIcs" data-id="${esc(w.id)}">📅 Lembrete no Google Agenda</button><button class="link" data-action="wishGive" data-id="${esc(w.id)}">já desisti</button><button class="link" data-action="wishDel" data-id="${esc(w.id)}">apagar</button></div></div>`).join('')}</section>` : ''}
          ${gave.length || bought.length ? `<section class="card soft"><h3>Como foi</h3>
            <p class="small">Desistiu de <b>${gave.length}</b> compra(s) e poupou <b>${brl(gave.reduce((a, w) => a + w.cents, 0))}</b> · comprou ${bought.length} depois de pensar</p>
            ${ws.filter((w) => w.status !== 'wait').slice(0, 10).map((w) => `<div class="hist-row"><span>${w.status === 'gaveup' ? '🎉' : '🛍️'} ${esc(w.name)} <small>· ${w.status === 'gaveup' ? 'desistiu' : 'comprou'}</small></span><b>${brl(w.cents)}</b></div>`).join('')}</section>` : ''}
          <p class="tiny">O app não manda notificação com ele fechado (não tem servidor). Pra ser avisada, use o 📅 Lembrete; ou abra o app depois de 24h que ele pergunta.</p>
        </main>${X.nav('mais')}</div>`;
    }
    function wishIcsText(w) {
      const pad = (n) => String(n).padStart(2, '0');
      const d = new Date(w.until);
      const dt = `${d.getFullYear()}${pad(d.getMonth() + 1)}${pad(d.getDate())}T${pad(d.getHours())}${pad(d.getMinutes())}00`;
      const e = new Date(d.getTime() + 15 * 60000);
      const de = `${e.getFullYear()}${pad(e.getMonth() + 1)}${pad(e.getDate())}T${pad(e.getHours())}${pad(e.getMinutes())}00`;
      const escI = (t) => String(t).replace(/\\/g, '\\\\').replace(/[,;]/g, (m) => '\\' + m).replace(/\n/g, '\\n');
      const stamp = new Date().toISOString().replace(/[-:]/g, '').replace(/\.\d+/, '');
      return ['BEGIN:VCALENDAR', 'VERSION:2.0', 'PRODID:-//Financas da Casa//PT-BR', 'BEGIN:VEVENT', `UID:${w.id}@financas-da-casa`, `DTSTAMP:${stamp}`,
        `DTSTART:${dt}`, `DTEND:${de}`, `SUMMARY:${escI(`Ainda quer comprar ${w.name}? (${brl(w.cents)})`)}`,
        `DESCRIPTION:${escI('Já passaram 24h. Abra o Finanças da Casa → Vontade de comprar e decida.')}`,
        'BEGIN:VALARM', 'ACTION:DISPLAY', 'DESCRIPTION:Vontade de comprar', 'TRIGGER:PT0M', 'END:VALARM', 'END:VEVENT', 'END:VCALENDAR'].join('\r\n') + '\r\n';
    }
    async function addGoalMove(goalId, cents, note) {
      await put({ id: Sec.uid(), type: 'goalmv', goalId, cents, date: today(), note: note || '', createdAt: new Date().toISOString() });
      const g = S.recs.find((r) => r.id === goalId);
      if (g && !g.doneAt && savedOf(g) >= g.target) { g.doneAt = new Date().toISOString(); await put(g); return 'done'; }
      if (g && g.doneAt && savedOf(g) < g.target) { g.doneAt = null; await put(g); }
      return '';
    }

    /* ---------- gato investidor + aprenda a investir (só ensina, nunca recomenda) ---------- */
    const TAXA_PADRAO = { selic: 13.75, data: '2026-11-04', fonte: 'padrao' }; // Copom de 04/11/2026
    const taxa = () => (S.cur.prefs.taxa && S.cur.prefs.taxa.selic ? S.cur.prefs.taxa : TAXA_PADRAO);
    const taxaVelha = (t) => (M.parse(today()) - M.parse(t.data)) / 86400000 > 31;
    async function buscarTaxa(manual) {
      const ctl = typeof AbortController !== 'undefined' ? new AbortController() : null;
      const tm = setTimeout(() => ctl && ctl.abort(), 8000);
      try {
        const r = await fetch('https://api.bcb.gov.br/dados/serie/bcdata.sgs.432/dados/ultimos/1?formato=json', { signal: ctl ? ctl.signal : undefined, cache: 'no-store' });
        const j = await r.json();
        const v = parseFloat(String(j[0].valor).replace(',', '.'));
        const [dd, mm, yy] = String(j[0].data).split('/');
        if (!(v > 0 && v < 100) || !yy) throw new Error('resposta estranha');
        S.cur.prefs.taxa = { selic: v, data: `${yy}-${mm}-${dd}`, fonte: 'bcb', checkedAt: new Date().toISOString() };
        await X.save(S.cur);
        if (manual) X.toast(`Taxa atualizada: Selic ${String(v).replace('.', ',')}% (Banco Central).`);
        return true;
      } catch (e) {
        if (manual) X.toast('Sem internet ou o site do Banco Central não respondeu. Usando a última taxa guardada.');
        return false;
      } finally { clearTimeout(tm); }
    }
    function ratesFrom(selic) {
      const cdi = Math.max(0, selic - 0.10);
      const mPoup = selic > 8.5 ? 0.005 : Math.pow(1 + 0.7 * selic / 100, 1 / 12) - 1;
      const mCdi = Math.pow(1 + cdi / 100, 1 / 12) - 1;
      return { cdi, mPoup, mCdi };
    }
    const irDe = (meses) => meses <= 6 ? 0.225 : meses <= 12 ? 0.20 : meses <= 24 ? 0.175 : 0.15;
    function simular(ini, mensal, meses, pct, selic) {
      const r = ratesFrom(selic), mRF = r.mCdi * pct / 100;
      let poup = ini, rf = ini;
      for (let i = 0; i < meses; i++) { poup = poup * (1 + r.mPoup) + mensal; rf = rf * (1 + mRF) + mensal; }
      const posto = ini + mensal * meses;
      const rfLiq = posto + (rf - posto) * (1 - irDe(meses));
      return { posto, poup: Math.round(poup), rf: Math.round(rfLiq), ir: irDe(meses), r };
    }
    const INV = {
      debochado: { oi: 'Eu sou o gato investidor. Não recomendo nada: eu só faço conta. Quem decide é você, depois de entender.',
        divida: 'Antes de sonhar com rendimento: você tem dívida aberta. Juros de dívida quase sempre comem qualquer rendimento no café da manhã.',
        reserva: 'Sem reserva de emergência ainda? A maioria dos guias começa por ela. Dá uma olhada na lição 1.',
        parado: 'Dinheiro parado na conta é dinheiro tirando soneca. Olha a diferença aí embaixo.' },
      acolhedor: { oi: 'Oi! Vou te mostrar como o dinheiro pode crescer com o tempo. Aqui é pra aprender, não é recomendação, tá?',
        divida: 'Uma coisa importante: você tem dívidas em aberto. Os juros delas costumam ser maiores que o rendimento de qualquer aplicação. Veja a lição 2 com calma.',
        reserva: 'Muita gente começa pela reserva de emergência. A lição 1 explica bem direitinho.',
        parado: 'Olha como até um valor pequeno muda com o tempo. Dá uma olhada nas barrinhas.' }
    };
    const iv = (k) => (INV[X.tone(S.cur)] || INV.acolhedor)[k];
    const LICOES = [
      ['1. Reserva de emergência vem primeiro', 'É o dinheiro pra imprevisto: geladeira quebrou, ficou sem renda, remédio. A ideia comum é juntar de 3 a 6 meses dos gastos essenciais da casa, num lugar seguro e que dá pra tirar no mesmo dia (liquidez diária). Aqui no app, a caixinha "Reserva de emergência" ajuda a acompanhar.'],
      ['2. Dívida cara antes de investir', 'Rotativo do cartão, cheque especial e muitos empréstimos cobram juros bem maiores do que qualquer aplicação rende. Na maioria das vezes, quitar ou renegociar essas dívidas "rende" mais do que investir. A tela Dívidas mostra um plano pra quitar.'],
      ['3. Os três pesos: segurança, liquidez e rendimento', 'Segurança é o risco de perder. Liquidez é a rapidez pra tirar o dinheiro. Rendimento é quanto ganha. Quase nunca dá pra ter os três no máximo ao mesmo tempo: quem promete tudo isso junto merece desconfiança.'],
      ['4. Poupança', 'Quando a Selic está acima de 8,5% ao ano, rende 0,5% ao mês + TR (uma taxa pequena). Abaixo disso, rende 70% da Selic. Não tem imposto de renda, mas o rendimento cai só no "aniversário" (o dia do mês em que você depositou).'],
      ['5. Tesouro Selic', 'É um título do governo federal: você empresta dinheiro pro governo. Acompanha a taxa Selic, dá pra resgatar em qualquer dia útil e é considerado o investimento de menor risco do país. Tem imposto de renda pela tabela regressiva e pode ter taxa de custódia da B3 (confira no site oficial tesourodireto.com.br).'],
      ['6. CDB, RDB e as "caixinhas" dos bancos', 'Você empresta dinheiro pro banco e ele paga uma porcentagem do CDI (ex.: 100% do CDI). Muitas "caixinhas" e "cofrinhos" de banco digital são CDBs ou RDBs por baixo. Têm a garantia do FGC (veja a lição 8). Repare se tem liquidez diária ou se o dinheiro fica preso até uma data.'],
      ['7. Imposto de renda na renda fixa', 'CDB, RDB e Tesouro pagam IR só sobre o que rendeu, e a alíquota cai com o tempo: 22,5% até 180 dias, 20% de 181 a 360 dias, 17,5% de 361 a 720 dias e 15% acima de 720 dias. Tirando antes de 30 dias ainda tem IOF. LCI e LCA são isentas de IR pra pessoa física, mas costumam ter um prazo mínimo antes de poder resgatar.'],
      ['8. FGC, a rede de proteção', 'Se um banco quebrar, o Fundo Garantidor de Créditos devolve até R$ 250 mil por CPF em cada instituição (ou grupo de bancos), com limite de R$ 1 milhão a cada 4 anos. Cobre poupança, conta, CDB, RDB, LCI e LCA. Tesouro Direto não precisa: a garantia é do governo.'],
      ['9. Renda variável (ações, fundos imobiliários)', 'O valor sobe e desce todo dia e pode dar prejuízo. Costuma fazer sentido só pra dinheiro que pode ficar parado por muitos anos, e depois da reserva pronta. Estude bastante antes.'],
      ['10. Como reconhecer golpe', 'Desconfie de: rendimento alto "garantido", pressa ("só hoje"), pedido de Pix pra pessoa física, "robô que ganha sozinho", e quem pede pra você chamar amigos. Antes de investir, confira se a empresa é autorizada pelo Banco Central ou pela CVM. Ninguém sério pede sua senha do banco.']
    ];
    function vInvestir() {
      const t = taxa(), velha = taxaVelha(t);
      const sim = S.sim || (S.sim = { ini: goals(true).reduce((a, g) => a + savedOf(g), 0), mensal: 10000, meses: 12, pct: 100 });
      const res = simular(sim.ini, sim.mensal, sim.meses, sim.pct, t.selic);
      const max = Math.max(res.posto, res.poup, res.rf, 1);
      const bar = (lbl, v, cls) => `<div class="inv-bar"><span>${lbl}</span><div class="inv-track"><div class="inv-fill ${cls}" style="width:${Math.max(3, v / max * 100).toFixed(1)}%"></div></div><b>${brl(v)}</b></div>`;
      const fala = debts().length ? iv('divida') : !goals(true).some((g) => /reserva|emerg/i.test(g.name)) ? iv('reserva') : iv('parado');
      const v = (c) => c ? (c / 100).toFixed(2).replace('.', ',') : '';
      const dt = M.parse(t.data).toLocaleDateString('pt-BR');
      return `<div class="page">
        <header class="topbar"><button class="icon-btn" data-action="invBack">‹ Voltar</button><div class="who"><small>Aprender, não recomendar</small><b>Gato investidor</b></div></header>
        <main class="content">
          <section class="card guide"><div class="guide-pet">${Pet.face({ pet: S.cur.pet, acc: 'oculos', mood: 'feliz', label: 'Mascote investidor' })}</div><div><b>${esc(iv('oi'))}</b><p>${esc(fala)}</p></div></section>
          <div class="seg">${btns('invTab', [['sim', '🧮 Simular'], ['aprenda', '📚 Aprenda a investir']], S.invTab || 'sim', '')}</div>
          ${(S.invTab || 'sim') === 'sim' ? `
          <section class="card">
            <label class="lbl" for="sini">Quanto já tem guardado</label><input class="field money" id="sini" inputmode="decimal" placeholder="0,00" value="${v(sim.ini)}">
            <label class="lbl" for="smen">Quanto vai guardar por mês</label><input class="field money" id="smen" inputmode="decimal" placeholder="0,00" value="${v(sim.mensal)}">
            <label class="lbl">Por quanto tempo</label><div class="chips">${btns('simMeses', [[6, '6 meses'], [12, '1 ano'], [24, '2 anos'], [60, '5 anos']], sim.meses)}</div>
            <label class="lbl">Renda fixa que paga</label><div class="chips">${btns('simPct', [[90, '90% do CDI'], [100, '100% do CDI'], [110, '110% do CDI']], sim.pct)}</div>
            <button class="btn primary wide" data-action="simCalc">Calcular</button>
          </section>
          <section class="card"><h3>Depois de ${sim.meses >= 12 && sim.meses % 12 === 0 ? `${sim.meses / 12} ano${sim.meses > 12 ? 's' : ''}` : `${sim.meses} meses`}</h3>
            ${bar('💤 Parado na conta', res.posto, 'p0')}${bar('🐷 Poupança', res.poup, 'p1')}${bar(`🏦 Renda fixa ${sim.pct}% do CDI <small>(já sem o IR de ${String(res.ir * 100).replace('.', ',')}%)</small>`, res.rf, 'p2')}
            <p class="small">Rendimento: poupança <b>+${brl(res.poup - res.posto)}</b> · renda fixa <b>+${brl(res.rf - res.posto)}</b> (líquido).</p>
            <p class="tiny">Conta aproximada, considerando a taxa de hoje parada o tempo todo (na vida real ela muda). Poupança sem a TR. CDI estimado como Selic − 0,10. Não é recomendação de investimento.</p></section>` : `
          <section class="card">${LICOES.map(([q, a]) => `<details class="faq"><summary>${q}</summary><p>${a}</p></details>`).join('')}
            <p class="tiny">Conteúdo educativo, conferido em novembro de 2026. Regras de imposto e garantias podem mudar: confira sempre nos sites oficiais. O app nunca indica onde investir.</p></section>`}
          <section class="card soft taxa-box">
            <p class="small">📈 Selic: <b>${String(t.selic).replace('.', ',')}% ao ano</b> · ${t.fonte === 'bcb' ? 'Banco Central' : t.fonte === 'manual' ? 'digitada por você' : 'valor guardado no app'}, de ${dt}</p>
            ${velha ? '<p class="small warn">⚠️ Essa taxa tem mais de um mês. Atualize pra conta ficar certa.</p>' : ''}
            <div class="wish-btns"><button class="link" data-action="taxaAtualizar">🔄 Atualizar pela internet</button><button class="link" data-action="taxaManual">✏️ Digitar a taxa</button></div>
            <p class="tiny">Fonte: API pública do Banco Central (série 432, meta da Selic). O app só lê esse número: não manda nada seu pra lugar nenhum.</p></section>
        </main>${X.nav('mais')}</div>`;
    }
    function readSim() {
      if (!S.sim) return;
      const a = document.getElementById('sini'); if (a) S.sim.ini = M.parseBRL(a.value);
      const b = document.getElementById('smen'); if (b) S.sim.mensal = M.parseBRL(b.value);
    }

    /* ---------- rotina do mês (lembretes que se repetem todo mês) ---------- */
    const rots = () => S.recs.filter((r) => r.type === 'rot').sort((a, b) => (a.group || '').localeCompare(b.group || '', 'pt-BR') || (a.day || 99) - (b.day || 99) || String(a.createdAt).localeCompare(String(b.createdAt)));
    const rotDone = (r, key) => S.recs.find((x) => x.type === 'rotdone' && x.rotId === r.id && (r.once || x.key === key));
    const rotActive = (key) => rots().filter((r) => !r.once || !rotDone(r, key) || (rotDone(r, key) || {}).key === key);
    // atrasado: passou do dia e não foi feito (não conta se o lembrete foi criado depois do dia, neste mês)
    const rotLate = (r, key) => {
      const now = new Date(); if (!r.day || rotDone(r, key) || r.day >= now.getDate()) return false;
      const c = new Date(r.createdAt || 0); return !(M.mkey(c) === key && c.getDate() > r.day);
    };
    const ROT_MODELOS = {
      bancos: { nome: '🏦 Relacionamento com bancos', itens: [
        ['Santander', 'Transferir do Nubank o valor da fatura + conta de consumo', 3, false],
        ['Santander', 'Pagar 1 conta de consumo pelo app Santander', 10, false],
        ['Santander', 'Conferir se a fatura está em débito automático e tem saldo', null, false],
        ['Santander', 'Usar o cartão Santander nas compras que já ia fazer (sem gastar a mais)', null, false],
        ['Itaú', 'Pagar a fatura pela conta Itaú', null, false],
        ['Itaú', 'Usar o cartão Itaú nas compras que já ia fazer', null, false],
        ['Todos', 'Pagar todas as faturas INTEIRAS (nunca o mínimo)', null, false],
        ['Todos', 'Atualizar a renda no Santander, Itaú e Banco do Brasil', null, true],
        ['Todos', 'Ativar o Open Finance (Nubank → Santander e Itaú)', null, true],
        ['Itaú', 'Ativar o aumento automático de limite no app', null, true],
        ['Leroy', 'Confirmar se a anuidade de R$ 39,99 é por mês ou por ano', null, true],
        ['Leroy', 'Ligar pra negociar a anuidade (se recusarem, avaliar cancelar)', null, true],
        ['Todos', 'Anotar no app se algum limite subiu (Carteira → cartão)', null, false]] },
      casa: { nome: '🏠 Rotina da casa', itens: [
        ['Casa', 'Conferir as contas do mês no app', 5, false],
        ['Casa', 'Revisar o orçamento: quanto sobrou em cada categoria', 25, false],
        ['Casa', 'Guardar um valor na caixinha', null, false],
        ['App', 'Fazer backup do app', 28, false]] }
    };
    function vRotina() {
      const key = M.mkey(new Date());
      const list = rotActive(key);
      const done = list.filter((r) => rotDone(r, key)).length;
      const first = {}; list.forEach((r) => { const g = r.group || 'Geral'; if (!first[g] || String(r.createdAt) < first[g]) first[g] = String(r.createdAt); });
      const groups = Object.keys(first).sort((a, b) => first[a].localeCompare(first[b]));
      const p = list.length ? Math.round(done / list.length * 100) : 0;
      const row = (r) => {
        const ok = !!rotDone(r, key);
        const late = rotLate(r, key);
        return `<div class="rot-row ${ok ? 'ok' : ''} ${late ? 'late' : ''}"><button class="rot-check" data-action="rotToggle" data-id="${esc(r.id)}" aria-pressed="${ok}" aria-label="${ok ? 'Desmarcar' : 'Marcar como feito'}">${ok ? '✓' : ''}</button>
          <button class="rot-txt" data-action="rotEdit" data-id="${esc(r.id)}"><span>${esc(r.name)}</span><small>${r.once ? 'uma vez só' : 'todo mês'}${r.day ? ` · até dia ${r.day}` : ''}${late ? ' · atrasado' : ''}</small></button></div>`;
      };
      return `<div class="page">
        <header class="topbar"><button class="icon-btn" data-action="rotBack">‹ Voltar</button><div class="who"><small>Lembretes que se repetem</small><b>Rotina do mês</b></div></header>
        <main class="content">
          <section class="card total"><span>${M.monthName(key)}</span><strong>${done} de ${list.length}</strong>
            <span class="sub">${list.length ? `${p}% feito${p === 100 ? ' 🎉' : ''}` : 'Nada na rotina ainda'}</span>
            ${list.length ? `<div class="bud-row ${p === 100 ? 'ok' : ''}"><div class="bud-bar"><div style="width:${p}%"></div></div></div>` : ''}</section>
          <button class="btn primary wide add-top" data-action="rotNew">＋ Novo lembrete</button>
          ${groups.map((g) => `<section class="card"><h3>${esc(g)}</h3>${list.filter((r) => (r.group || 'Geral') === g).map(row).join('')}</section>`).join('')}
          <section class="card soft"><h3>Modelos prontos</h3><p class="small">Toque pra adicionar de uma vez. Depois dá pra editar ou apagar cada item.</p>
            ${Object.entries(ROT_MODELOS).map(([k, m]) => `<button class="btn wide" data-action="rotModelo" data-v="${k}">${m.nome}&nbsp;<small>(${m.itens.length} itens)</small></button>`).join('')}</section>
          <p class="tiny">Todo dia 1º a lista recomeça desmarcada. Itens "uma vez só" somem depois de feitos. Pra aviso no celular, use 📅 abaixo.</p>
          ${list.some((r) => r.day && !r.once) ? '<button class="btn wide" data-action="rotIcs">📅 Mandar os lembretes com dia pro Google Agenda</button>' : ''}
        </main>${X.nav('mais')}</div>`;
    }
    function vRotForm() {
      const r = S.rot;
      const groups = [...new Set(['Santander', 'Itaú', 'Nubank', 'Casa', ...rots().map((x) => x.group).filter(Boolean)])];
      return `<div class="page form-page">
        <header class="topbar"><button class="icon-btn" data-action="rotFBack">‹ Voltar</button><div class="who"><b>${r.id ? 'Editar' : 'Novo'} lembrete</b></div></header>
        <main class="content"><section class="card">
          <label class="lbl" for="rname">O que fazer?</label><input class="field" id="rname" maxlength="80" value="${esc(r.name)}" placeholder="Ex.: Pagar a conta de luz pelo Santander">
          <label class="lbl" for="rgroup">Grupo</label><input class="field" id="rgroup" maxlength="20" value="${esc(r.group || '')}" placeholder="Ex.: Santander">
          <div class="chips sugs">${groups.map((g) => `<button class="chip sm ${r.group === g ? 'on' : ''}" data-action="rotGroup" data-v="${esc(g)}">${esc(g)}</button>`).join('')}</div>
          <label class="lbl" for="rday">Até que dia? <span class="tiny">(opcional)</span></label>
          <select class="field" id="rday"><option value="">Sem dia certo</option>${Array.from({ length: 31 }, (_, i) => `<option value="${i + 1}" ${r.day === i + 1 ? 'selected' : ''}>Dia ${i + 1}</option>`).join('')}</select>
          <label class="lbl">Repete?</label><div class="seg">${btns('rotOnce', [['0', 'Todo mês'], ['1', 'Uma vez só']], r.once ? '1' : '0', '')}</div>
        </section>
        <button class="btn primary wide big-save" data-action="rotSave">Salvar</button>
        ${r.id ? '<button class="btn danger-outline wide" data-action="rotDel">Apagar</button>' : ''}</main></div>`;
    }
    function readRot() {
      if (!S.rot) return;
      const g = (id) => document.getElementById(id);
      if (g('rname')) S.rot.name = g('rname').value;
      if (g('rgroup')) S.rot.group = g('rgroup').value.trim();
      if (g('rday')) S.rot.day = Number(g('rday').value) || null;
    }
    function rotIcsText() {
      const L = ['BEGIN:VCALENDAR', 'VERSION:2.0', 'PRODID:-//Financas da Casa//PT-BR'];
      const stamp = new Date().toISOString().replace(/[-:]/g, '').replace(/\.\d+/, '');
      const escI = (t) => String(t).replace(/\\/g, '\\\\').replace(/[,;]/g, (m) => '\\' + m).replace(/\n/g, '\\n');
      const now = new Date();
      rots().filter((r) => r.day && !r.once).forEach((r) => {
        const d = Math.min(r.day, 28); const pad = (n) => String(n).padStart(2, '0');
        const ds = `${now.getFullYear()}${pad(now.getMonth() + 1)}${pad(d)}`;
        L.push('BEGIN:VEVENT', `UID:rot-${r.id}@financas-da-casa`, `DTSTAMP:${stamp}`, `DTSTART;VALUE=DATE:${ds}`, 'RRULE:FREQ=MONTHLY',
          `SUMMARY:${escI(`${r.group ? r.group + ': ' : ''}${r.name}`)}`, 'BEGIN:VALARM', 'ACTION:DISPLAY', `DESCRIPTION:${escI(r.name)}`, 'TRIGGER:-PT15H', 'END:VALARM', 'END:VEVENT');
      });
      L.push('END:VCALENDAR');
      return L.map((l) => l.length > 74 ? l.match(/.{1,74}/g).join('\r\n ') : l).join('\r\n') + '\r\n';
    }

    /* ---------- caixa dos próximos dias: o dinheiro dá até a próxima entrada? ---------- */
    const incs = () => S.recs.filter((r) => r.type === 'inc').sort((a, b) => (a.day || 0) - (b.day || 0) || String(a.date || '').localeCompare(String(b.date || '')));
    const exps = () => S.recs.filter((r) => r.type === 'exp' && !r.done);
    const ymdOf = (d) => M.ymd(d);
    // Conta paga no cartão: o dinheiro sai na data de vencimento da fatura em que ela cai (+ taxa, se tiver)
    S.pushed = [];
    function moveToCard(ev, m, endS) {
      const w = S.recs.find((x) => x.id === m.wallet && x.kind === 'cartao'); if (!w) return false;
      const k = M.faturaOf(m.from, w.closeDay, w.dueDay); const due = ymdOf(M.faturaDates(k, w.closeDay, w.dueDay).due);
      const tot = m.cents + m.fee;
      const mes = m.key ? ` de ${M.monthName(m.key).slice(0, 3).toLowerCase()}` : '';
      const item = { date: due, cents: -tot, name: `${m.name}${mes} (no ${w.name})`, emo: '💳', kind: m.kind, id: m.id, key: m.key, moved: true, fee: m.fee, orig: m.from, fatKey: k, card: w.name };
      if (due <= endS) ev.push(item); else S.pushed.push(item);
      return true;
    }
    function caixaPlan(dias) {
      S.pushed = [];
      const t0 = M.parse(today());
      const end = dias === 'fim' ? new Date(t0.getFullYear(), t0.getMonth() + 1, 0) : new Date(t0.getFullYear(), t0.getMonth(), t0.getDate() + Number(dias));
      const endS = ymdOf(end), todayS = today();
      const ev = [];
      // saídas: contas, dívidas e faturas ainda não pagas (atrasadas entram hoje)
      const k0 = M.mkey(t0), seen = new Set();
      for (let k = k0, i = 0; k <= M.mkey(end) && i < 3; k = M.addMonths(k, 1), i++) {
        dueList(k).forEach((d) => {
          const id = `${d.kind}|${d.id}|${d.key}`; if (seen.has(id) || d.paid || d.other) return; seen.add(id);
          const ds = ymdOf(d.due); if (ds > endS) return;
          const amt = d.mine !== undefined ? d.mine : d.cents;
          const bill = d.kind === 'bill' ? S.recs.find((x) => x.id === d.id) : null;
          if (bill && bill.cardPay && moveToCard(ev, { name: d.name, cents: amt, fee: bill.cardFee || 0, wallet: bill.cardPay, from: ds < todayS ? todayS : ds, kind: 'bill', id: d.id, key: d.key }, endS)) return;
          ev.push({ date: ds < todayS ? todayS : ds, late: ds < todayS, cents: -amt, name: d.name, emo: d.emo, kind: d.kind, id: d.id, key: d.key, estimated: d.estimated, canCard: d.kind === 'bill' });
        });
      }
      // faturas que vencem no período mas não têm nada lançado: aparecem com R$ 0 pra você informar o valor real
      for (let k = k0, i = 0; k <= M.mkey(end) && i < 3; k = M.addMonths(k, 1), i++) {
        wallets('cartao').forEach((w) => {
          if (seen.has(`fatura|${w.id}|${k}`)) return;
          const fs = faturaStatus(w, k); if (fs.id === 'paga') return;
          const ds = ymdOf(fs.due); if (ds < todayS || ds > endS) return;
          ev.push({ date: ds, cents: 0, name: `Fatura ${w.name} (nada lançado)`, emo: '💳', kind: 'fatura', id: w.id, key: k, empty: true });
        });
      }
      exps().forEach((e) => {
        if (e.date > endS) return;
        const from = e.date < todayS ? todayS : e.date;
        if (e.cardPay && moveToCard(ev, { name: e.name, cents: e.cents, fee: e.cardFee || 0, wallet: e.cardPay, from, kind: 'exp', id: e.id }, endS)) return;
        ev.push({ date: from, late: e.date < todayS, cents: -e.cents, name: e.name, emo: '🗓️', kind: 'exp', id: e.id, canCard: true });
      });
      // entradas previstas
      incs().forEach((r) => {
        if (r.once) { if (r.date >= todayS && r.date <= endS) ev.push({ date: r.date, cents: r.cents, name: r.name, emo: '💵', kind: 'inc', id: r.id }); return; }
        for (let k = k0, i = 0; k <= M.mkey(end) && i < 3; k = M.addMonths(k, 1), i++) {
          const ds = ymdOf(M.dayIn(k, r.day)); if (ds >= todayS && ds <= endS) ev.push({ date: ds, cents: r.cents, name: r.name, emo: '💵', kind: 'inc', id: r.id });
        }
      });
      // no mesmo dia, entradas antes das saídas
      ev.sort((a, b) => a.date.localeCompare(b.date) || b.cents - a.cents);
      const cx = S.cur.prefs.caixa || null;
      let bal = cx ? cx.cents : 0, min = bal, minDate = todayS, firstNeg = null;
      const days = [];
      ev.forEach((e) => {
        let d = days[days.length - 1]; if (!d || d.date !== e.date) { d = { date: e.date, items: [], bal: 0 }; days.push(d); }
        d.items.push(e); bal += e.cents; d.bal = bal;
        if (bal < min) { min = bal; minDate = e.date; }
        if (bal < 0 && !firstNeg) firstNeg = e.date;
      });
      const outT = -ev.filter((e) => e.cents < 0).reduce((a, e) => a + e.cents, 0), inT = ev.filter((e) => e.cents > 0).reduce((a, e) => a + e.cents, 0);
      return { ev, days, start: cx ? cx.cents : 0, hasStart: !!cx, startDate: cx && cx.date, end: bal, endS, min, minDate, firstNeg, outT, inT };
    }
    function vCaixa2() {
      const win = S.cxWin || 15;
      const P = caixaPlan(win);
      const dl = (s) => { const d = M.parse(s); return s === today() ? 'Hoje' : `${['dom', 'seg', 'ter', 'qua', 'qui', 'sex', 'sáb'][d.getDay()]}, ${M.shortDate(d)}`; };
      let alerta = '';
      if (P.firstNeg) {
        const nextIn = P.ev.find((e) => e.cents > 0 && e.date > P.firstNeg);
        const antes = P.ev.filter((e) => e.cents < 0 && e.date <= P.firstNeg);
        alerta = `<section class="card alert-card"><b>⚠️ Falta ${brl(-P.min)} no ${dl(P.minDate).toLowerCase()}</b>
          <p class="small">O dinheiro fica negativo a partir de ${dl(P.firstNeg).toLowerCase()}${nextIn ? `, antes de entrar <b>${brl(nextIn.cents)}</b> (${esc(nextIn.name)}) no ${dl(nextIn.date).toLowerCase()}` : ''}.</p>
          <p class="small"><b>O que dá pra fazer:</b></p>
          <ul class="small tips">${nextIn ? `<li>Ligar e pedir pra mudar o vencimento de alguma conta pra depois do dia ${M.parse(nextIn.date).getDate()} (muitas empresas deixam).</li>` : ''}
            <li>Ver se alguma conta pode ser paga em partes, ou adiada sem juros.</li>
            <li>Segurar gastos que não são essenciais até ${nextIn ? `o dia ${M.parse(nextIn.date).getDate()}` : 'entrar dinheiro'}.</li>
            <li>Se for usar o cartão ou o limite da conta pra cobrir, saiba que juro de rotativo e cheque especial é muito alto.</li></ul>
          ${antes.length ? `<p class="tiny">Até ${dl(P.firstNeg).toLowerCase()} saem ${brl(-antes.reduce((a, e) => a + e.cents, 0))}.</p>` : ''}</section>`;
      } else if (P.ev.length && P.hasStart) {
        alerta = `<section class="card ok-card"><b>✅ O dinheiro dá!</b><p class="small">O menor saldo é ${brl(P.min)} (${dl(P.minDate).toLowerCase()}). No fim do período sobram ${brl(P.end)}.</p></section>`;
      }
      return `<div class="page">
        <header class="topbar"><button class="icon-btn" data-action="cx2Back">‹ Voltar</button><div class="who"><small>O dinheiro dá?</small><b>Próximos dias</b></div></header>
        <main class="content">
          <div class="chips">${btns('cxWin', [[7, '7 dias'], [15, '15 dias'], [30, '30 dias'], ['fim', 'Até o fim do mês']], win)}</div>
          <section class="card total"><span>Dinheiro hoje (somando as contas)</span><strong>${P.hasStart ? brl(P.start) : '—'}</strong>
            <span class="sub">${P.hasStart ? `informado ${P.startDate === today() ? 'hoje' : `em ${M.shortDate(M.parse(P.startDate))}`}` : 'Diga quanto tem pra fazer a conta'}</span>
            <button class="btn ${P.hasStart ? '' : 'primary'} sm-btn" data-action="cxSaldo">${P.hasStart ? '✏️ Atualizar' : 'Informar quanto tenho'}</button></section>
          ${P.hasStart && P.startDate !== today() ? '<p class="small warn-txt">⏰ O valor de hoje é de outro dia. Atualize pra conta ficar certa.</p>' : ''}
          <div class="sum3 cx3"><div><small>Entra</small><b class="pos">+${brl(P.inT)}</b></div><div><small>Sai</small><b class="neg">−${brl(P.outT)}</b></div><div><small>Fica</small><b class="${P.end < 0 ? 'neg' : ''}">${brl(P.end)}</b></div></div>
          ${alerta}
          <div class="add-row add-top"><button class="btn primary" data-action="incNew">＋ Entrada prevista</button><button class="btn" data-action="expNew">＋ Gasto previsto</button></div>
          <section class="card"><h3>Dia a dia</h3>
            ${P.days.length ? P.days.map((d) => `<div class="cx-day"><div class="cx-dh"><b>${dl(d.date)}</b><span class="${d.bal < 0 ? 'neg' : ''}">fica ${brl(d.bal)}</span></div>
              ${d.items.map((e) => `<div class="cx-it ${e.cents > 0 ? 'in' : ''}"><span>${esc(e.emo)} ${esc(e.name)}${e.late ? ' <small class="neg">atrasada</small>' : ''}${e.estimated ? ' <small>(estimado)</small>' : ''}</span>
                <span class="cx-r"><b class="${e.cents > 0 ? 'pos' : ''}">${e.cents > 0 ? '+' : '−'}${brl(Math.abs(e.cents))}</b>${e.moved ? `<small>era dia ${M.parse(e.orig).getDate()}${e.fee ? ` · taxa ${brl(e.fee)}` : ''}</small><button class="link" data-action="cxUncard" data-kind="${e.kind}" data-id="${esc(e.id)}">voltar pra conta</button>` : ''}${e.kind === 'fatura' ? `<button class="link" data-action="fatVal" data-id="${esc(e.id)}" data-k="${e.key}">✏️ valor real</button>` : ''}${e.kind === 'exp' && !e.moved ? `<button class="link" data-action="expDone" data-id="${esc(e.id)}">✓ paguei</button>` : ''}${e.canCard && wallets('cartao').length ? `<button class="link" data-action="cxCard" data-kind="${e.kind}" data-id="${esc(e.id)}">💳 pagar no crédito</button>` : ''}</span></div>`).join('')}</div>`).join('')
              : '<p class="empty">Nada previsto nesse período. Cadastre contas fixas, dívidas e entradas previstas.</p>'}</section>
          ${S.pushed.length ? `<section class="card soft"><h3>💳 Empurrado pro cartão (depois do período)</h3>
            ${S.pushed.map((e) => `<div class="hist-row push-row"><span>${esc(e.name)} <small>· fatura de ${M.monthName(e.fatKey).slice(0, 3).toLowerCase()}, vence ${M.shortDate(M.parse(e.date))}</small></span><span class="cx-r"><b>${brl(-e.cents)}</b><button class="link" data-action="cxUncard" data-kind="${e.kind}" data-id="${esc(e.id)}">voltar pra conta</button></span></div>`).join('')}
            <p class="tiny">Se você usar ✏️ valor real nessa fatura e o valor do banco já incluir essas contas, volte elas pra conta aqui pra não contar duas vezes.</p>
            <p class="tiny">Esse dinheiro não some: ele sai no vencimento da fatura. Veja "30 dias" ou "fim do mês" pra conferir se o mês que vem aguenta. Não pague só o mínimo da fatura: o rotativo é o juro mais caro que existe.</p></section>` : ''}
          <section class="card"><h3>Entradas previstas</h3>
            ${incs().length ? incs().map((r) => `<button class="w-row" data-action="incEdit" data-id="${esc(r.id)}"><span class="w-ico">💵</span><span class="tx-mid"><b>${esc(r.name)}</b><small>${r.once ? `só em ${M.shortDate(M.parse(r.date))}` : `todo dia ${r.day}`}</small></span><b>${brl(r.cents)}</b></button>`).join('')
              : '<p class="empty">Ex.: salário dia 5, outra renda dia 15.</p>'}</section>
          ${exps().length ? `<section class="card"><h3>Gastos previstos (avulsos)</h3>${exps().map((e) => `<button class="w-row" data-action="expEdit" data-id="${esc(e.id)}"><span class="w-ico">🗓️</span><span class="tx-mid"><b>${esc(e.name)}</b><small>${M.shortDate(M.parse(e.date))}</small></span><b>${brl(e.cents)}</b></button>`).join('')}</section>` : ''}
          <p class="tiny">Entram aqui: contas fixas, parcelas de dívidas e faturas ainda não pagas (as atrasadas contam pra hoje), os gastos previstos e as entradas previstas. A fatura usa o que você lançou no cartão; toque em ✏️ valor real pra usar o valor do app do banco.</p>
        </main>${X.nav('mais')}</div>`;
    }
    function vIncForm() {
      const r = S.inc, isExp = r.type === 'exp';
      const v = (c) => c ? (c / 100).toFixed(2).replace('.', ',') : '';
      return `<div class="page form-page">
        <header class="topbar"><button class="icon-btn" data-action="incBack">‹ Voltar</button><div class="who"><b>${r.id ? 'Editar' : 'Novo'} ${isExp ? 'gasto previsto' : 'entrada prevista'}</b></div></header>
        <main class="content"><section class="card">
          <label class="lbl" for="iname">${isExp ? 'O que vai pagar?' : 'De onde vem?'}</label><input class="field" id="iname" maxlength="40" value="${esc(r.name)}" placeholder="${isExp ? 'Ex.: Sinal do curso' : 'Ex.: Salário, Bolsa, Freela'}">
          <label class="lbl" for="ival">Valor</label><input class="field money" id="ival" inputmode="decimal" placeholder="0,00" value="${v(r.cents)}">
          ${isExp ? '' : `<label class="lbl">Repete?</label><div class="seg">${btns('incOnce', [['0', 'Todo mês'], ['1', 'Só uma vez']], r.once ? '1' : '0', '')}</div>`}
          ${!isExp && !r.once ? `<label class="lbl" for="iday">Cai todo dia</label><select class="field" id="iday">${Array.from({ length: 31 }, (_, i) => `<option value="${i + 1}" ${r.day === i + 1 ? 'selected' : ''}>Dia ${i + 1}</option>`).join('')}</select>`
            : `<label class="lbl" for="idate">Data</label><input class="field" id="idate" type="date" value="${esc(r.date || today())}">`}
        </section>
        <button class="btn primary wide big-save" data-action="incSave">Salvar</button>
        ${r.id ? '<button class="btn danger-outline wide" data-action="incDel">Apagar</button>' : ''}</main></div>`;
    }
    function readInc() {
      if (!S.inc) return; const g = (id) => document.getElementById(id);
      if (g('iname')) S.inc.name = g('iname').value; if (g('ival')) S.inc.cents = M.parseBRL(g('ival').value);
      if (g('iday')) S.inc.day = Number(g('iday').value); if (g('idate')) S.inc.date = g('idate').value;
    }

    /* ---------- menu "Mais": todas as funções + busca + ajuda ---------- */
    const FEATURES = [
      ['goCaixa2', '📅', 'Próximos dias', 'O dinheiro dá até a próxima entrada? Contas × entradas dia a dia', 'caixa fluxo previsao proximos dias falta sobra dinheiro da entrada salario dia 15 quinzena'],
      ['goRotina', '✅', 'Rotina do mês', 'Lembretes que se repetem: bancos, faturas, backup', 'rotina lembrete lembrar todo mes tarefa banco santander itau relacionamento checklist'],
      ['goContas', '🧾', 'Contas do mês', 'Checklist de aluguel, luz, água, faturas; marcar como paga', 'contas fixas checklist vencimento luz agua aluguel falta pagar'],
      ['goPlan', '📊', 'Orçamento', 'Esperado × real por categoria, entradas e gastos', 'planejar planejamento limite meta categoria esperado'],
      ['goResumo', '📈', 'Resumo e gráficos', 'Rosca por categoria, mês a mês, contas em dia', 'grafico pizza rosca resumo historico comparacao'],
      ['goRelatorio', '🖨️', 'Relatório do mês', 'Imprimir, salvar PDF ou mandar resumo no WhatsApp', 'relatorio pdf imprimir whatsapp compartilhar'],
      ['goDividas', '💸', 'Dívidas', 'Empréstimos, contas parceladas, acordos e plano pra quitar', 'divida emprestimo parcelado carne crediario acordo quitar'],
      ['goCaixinhas', '🐷', 'Caixinhas', 'Metas pra guardar dinheiro com prazo e trilha', 'caixinha meta guardar poupar reserva emergencia objetivo economizar'],
      ['goVontades', '🛒', 'Vontade de comprar', 'Anota, espera 24h e decide com calma', 'vontade comprar desejo impulso 24h esperar compra'],
      ['goInvestir', '🐱', 'Gato investidor', 'Simulador (poupança × renda fixa) e Aprenda a investir', 'investir investimento rendimento poupanca cdb tesouro selic cdi render aprender aprenda'],
      ['goSubs', '📺', 'Assinaturas', 'Netflix, Spotify… total por mês e por ano, teste grátis', 'assinatura streaming netflix spotify teste gratis'],
      ['tab:carteira', '💳', 'Carteira', 'Contas, cartões e faturas; gastos por Pix, débito…', 'cartao fatura conta banco pix debito credito dinheiro'],
      ['tab:extrato', '☰', 'Extrato', 'Todos os lançamentos do mês, filtros', 'extrato lancamentos gastos receitas lista'],
      ['tab:settings', '⚙️', 'Ajustes', 'Mascote, letra, tema, senha, backup, perfis, cadernos', 'ajustes configuracoes senha backup mascote tema letra perfil caderno']
    ];
    const FAQ = [
      ['Como lanço um gasto?', 'Toque no ＋ do meio da barra de baixo, digite o valor, escolha a categoria e a forma de pagamento e toque em Salvar.'],
      ['Onde fica o relatório do mês?', 'Aqui no Mais → Relatório do mês, ou no Início/Resumo. Dá pra imprimir, salvar PDF ou mandar resumo.'],
      ['Compra parcelada no cartão vai em Dívidas?', 'Não. Lance como gasto no Crédito com as parcelas: ela já entra nas faturas. Em Dívidas vão empréstimos, carnês/crediário e acordos.'],
      ['Dívida eu lanço como gasto?', 'Não. Cadastre em Dívidas. Cada parcela que você marcar como paga vira um gasto sozinha.'],
      ['Como faço backup?', 'Mais → Ajustes → Backup → Salvar backup no celular (ou Enviar pro Drive/WhatsApp). Faça pelo menos uma vez por mês.'],
      ['Os celulares sincronizam?', 'Não. Cada celular guarda os próprios dados, sem internet. Pra levar pra outro celular, use backup e restaurar.'],
      ['Como recebo lembrete das contas?', 'Contas do mês → Mandar pro Google Agenda. Ele avisa 3 dias antes e no dia, mesmo com o app fechado.'],
      ['Guardar na caixinha conta como gasto?', 'Não. A caixinha é só uma anotação de quanto você separou pra uma meta. O dinheiro de verdade fica onde você guardar.'],
      ['Como funciona a vontade de comprar?', 'Anote o que quer e o preço. Depois de 24h o app pergunta se ainda quer. Se desistir, o valor entra no "poupado" e pode ir pra uma caixinha.'],
      ['Compra no cartão conta em qual mês?', 'Nos gastos, no mês em que você comprou. Quando você marca a fatura como paga, o valor entra em "💸 Saiu da conta" no mês do pagamento. Uma coisa é o que você gastou; a outra é o dinheiro que saiu da conta.'],
      ['Paguei uma parcela adiantada. Como marco?', 'Abra a dívida: em "Qual parcela?", escolha o mês da parcela que você pagou, coloque o valor e toque em Paguei. O gasto entra hoje.'],
      ['Como controlo Luz, Aluguel… dentro de Casa?', 'No planejamento, toque em "detalhar em itens". Depois, ao lançar um gasto em Casa, escolha o item (Luz, Aluguel…). O Orçamento mostra cada item: gasto × planejado.'],
      ['O app diz onde investir?', 'Não. O Gato investidor só faz contas e ensina o básico. A taxa Selic vem da API pública do Banco Central (o app só lê o número).'],
      ['Esqueci a senha. E agora?', 'Na tela da senha, toque em "Esqueci a senha" e use o código de recuperação que apareceu quando a senha foi criada.']
    ];
    function vMais() {
      return `<div class="page">
        <header class="topbar"><div class="who"><small>Tudo do app</small><b>Mais</b></div></header>
        <main class="content">
          <input class="field search" id="busca" type="search" placeholder="🔎 Buscar: relatório, dívida, backup…" autocomplete="off" aria-label="Buscar função ou ajuda">
          ${simple() ? '<p class="small">Modo fácil ligado: algumas funções estão escondidas. Dá pra mostrar tudo em Ajustes → Modo do app.</p>' : ''}
          <section class="card" id="feat-list">${FEATURES.filter(([act]) => !(simple() && SIMPLE_HIDE.includes(act))).map(([act, emo, t, d, kw]) => {
            const [a, v] = act.split(':');
            return `<button class="w-row feat" data-action="${a}" ${v ? `data-v="${v}"` : ''} data-kw="${esc((t + ' ' + d + ' ' + kw).toLowerCase())}"><span class="w-ico">${emo}</span><span class="tx-mid"><b>${t}</b><small>${d}</small></span><span class="chev">›</span></button>`;
          }).join('')}<p class="empty none-found" hidden>Nada encontrado nas funções. Veja a ajuda abaixo.</p></section>
          <section class="card" id="faq"><h3>Ajuda rápida</h3>${FAQ.map(([q, a]) => `<details class="faq" data-kw="${esc((q + ' ' + a).toLowerCase())}"><summary>${q}</summary><p>${a}</p></details>`).join('')}</section>
        </main>${X.nav('mais')}</div>`;
    }
    function filterMais(q) {
      const n = q.toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '').trim();
      const norm = (t) => t.normalize('NFD').replace(/[\u0300-\u036f]/g, '');
      let shown = 0;
      document.querySelectorAll('.feat').forEach((el) => { const ok = !n || norm(el.dataset.kw).includes(n); el.hidden = !ok; if (ok) shown++; });
      document.querySelectorAll('.faq').forEach((el) => { const ok = !n || norm(el.dataset.kw).includes(n); el.hidden = !ok; if (ok && n) el.open = true; });
      const nf = document.querySelector('.none-found'); if (nf) nf.hidden = shown > 0;
    }

    /* ---------- telas de dívidas ---------- */
    function vDividas() {
      const ds = debts(), dsAll = debts(true);
      const quit = dsAll.filter((d) => d.quitada);
      const total = ds.reduce((a, d) => a + saldoDe(d), 0), mensal = ds.reduce((a, d) => a + d.parcela, 0);
      const dias = diasSemDivida();
      const mode = S.cur.prefs.debtMode || 'menor';
      const extra = S.cur.prefs.debtExtra || 0;
      const plan = payoffPlan(mode, extra);
      const when = (m) => { const d = new Date(); d.setMonth(d.getMonth() + m - 1); return M.monthName(M.mkey(d)).slice(0, 3) + '/' + String(d.getFullYear()).slice(2); };
      const key = M.mkey(new Date());
      return `<div class="page">
        <header class="topbar"><button class="icon-btn" data-action="tab" data-v="home">‹ Início</button>
          <div class="who"><b>Dívidas</b><small>${esc(X.ledgerName())}</small></div></header>
        <main class="content">
          ${X.ledgerBar()}
          <section class="card total ${ds.length ? '' : 'st-bg-paga'}">
            <span>${ds.length ? 'Você ainda deve (aprox.)' : 'Nenhuma dívida em aberto'}</span>
            <strong>${brl(total)}</strong>
            <span class="sub">${ds.length ? `${brl(mensal)} por mês em parcelas · ${ds.length} dívida(s)` : quit.length ? `${quit.length} dívida(s) quitada(s) 🎉` : 'Que maravilha!'}</span>
            ${dias !== null ? `<span class="bal">🏅 <b>${dias}</b> dia${dias === 1 ? '' : 's'} sem dívida nova</span>` : ''}
          </section>
          <button class="btn primary wide add-top" data-action="newDebt">＋ Nova dívida</button>
          ${(() => { const byB = {}; ds.filter((d) => d.creditor).forEach((d) => { byB[d.creditor] = (byB[d.creditor] || 0) + saldoDe(d); });
            const ks = Object.keys(byB); return ks.length > 1 ? `<p class="small">Por credor: ${ks.sort((a, b) => byB[b] - byB[a]).map((k) => `${esc(k)} ${brl(byB[k])}`).join(' · ')}</p>` : ''; })()}
          ${(() => {
            const row = (d) => {
              const pct = Math.round(d.pagas / d.total * 100);
              const paid = debtPaidIn(d, key);
              return `<button class="debt-row" data-action="openDebt" data-id="${esc(d.id)}">
                <div class="bud-top"><span>${esc(d.emo || '💸')} <b>${esc(d.name)}</b>${d.creditor ? ` <small>· ${esc(d.creditor)}</small>` : ''}</span><span><b>${brl(saldoDe(d))}</b></span></div>
                <div class="bud-row ${pct >= 80 ? 'ok' : ''}"><div class="bud-bar"><div style="width:${pct}%"></div></div></div>
                <small class="bud-note">${d.pagas} de ${d.total} parcelas pagas (${pct}%) · parcela ${brl(d.parcela)}${d.juros ? ` · juros ${String(d.juros).replace('.', ',')}% a.m.` : ''} · ${paid ? 'paga este mês ✓' : `vence dia ${d.dueDay}`}</small></button>`;
            };
            const groups = DEBT_KINDS.map(([k, emo, title]) => ({ k, emo, title, list: ds.filter((d) => (d.kind || 'emprestimo') === k) })).filter((g) => g.list.length);
            return (groups.length ? groups.map((g) => `<section class="card"><h3>${g.emo} ${g.title}</h3>${g.list.map(row).join('')}
                <small class="bud-note">Total: ${brl(g.list.reduce((a, d) => a + saldoDe(d), 0))} · ${brl(g.list.reduce((a, d) => a + d.parcela, 0))}/mês</small></section>`).join('')
              : '<section class="card"><h3>Minhas dívidas</h3><p class="empty">Aqui entram empréstimos, contas parceladas fora do cartão (carnê, crediário) e acordos. Compra parcelada no cartão não: ela já está na fatura.</p></section>')
              ;
          })()}
          ${(() => {
            const ci = cardInstallments(); if (!ci.length) return '';
            return `<section class="card soft"><h3>💳 Parcelados no cartão <small class="tiny">(só pra consulta)</small></h3>
              ${ci.map((c) => `<div class="hist-row"><span>${esc(c.name)} <small>· ${esc(c.card)} · faltam ${c.left} de ${c.total}</small></span><b>${brl(c.parcela)}/mês</b></div>`).join('')}
              <p class="tiny">Ainda falta ${brl(ci.reduce((a, c) => a + c.parcela * c.left, 0))} no total. Isso já está nas faturas, por isso não soma no "Você ainda deve".</p></section>`;
          })()}
          ${ds.length > 0 ? `<section class="card"><h3>Plano pra quitar</h3>
            <div class="seg">${btns('debtMode', [['menor', 'Menor primeiro'], ['juros', 'Maior juros primeiro']], mode, '')}</div>
            <p class="tiny">${mode === 'menor' ? 'Bola de neve: quita a menor primeiro, ganha ânimo e o valor da parcela livre vai pra próxima.' : 'Avalanche: ataca a de juros mais altos primeiro e paga menos juros no total.'}</p>
            <label class="lbl" for="dextra">Se sobrar um dinheiro extra por mês, quanto dá pra pôr nas dívidas?</label>
            <div class="row"><input class="field money" id="dextra" inputmode="decimal" placeholder="0,00" value="${extra ? (extra / 100).toFixed(2).replace('.', ',') : ''}"><button class="btn" data-action="debtExtra">Simular</button></div>
            <ol class="plan-list">${plan.order.map((d, i) => `<li class="${i === 0 ? 'focus' : ''}"><b>${esc(d.name)}</b>${i === 0 ? ' <span class="st st-logo">foco agora</span>' : ''}
              <small>${brl(saldoDe(d))}${d.juros ? ` · ${String(d.juros).replace('.', ',')}% a.m.` : ''} · quitada em ~${when(plan.months.get(d.id) || restantes(d))}</small></li>`).join('')}</ol>
            <p class="tiny">Estimativa aproximada, sem calcular juros. Serve pra ver a ordem e o ritmo.</p>
          </section>` : ''}
          ${quit.length ? `<section class="card"><h3>Quitadas 🎉</h3>${quit.map((d) => `<button class="w-row" data-action="openDebt" data-id="${esc(d.id)}"><span class="w-ico">✅</span><span class="tx-mid"><b>${esc(d.name)}</b><small>${d.total} parcelas pagas</small></span></button>`).join('')}</section>` : ''}
        </main>${X.nav('home')}</div>`;
    }
    function vDivida() {
      const d = S.recs.find((r) => r.id === S.dv);
      if (!d) return vDividas();
      const key = M.mkey(new Date());
      const paid = debtPaidIn(d, key);
      const pct = Math.round(d.pagas / d.total * 100);
      const cards = wallets('cartao'), contas = wallets('conta');
      const P = S.dp || { pay: d.pay || 'pix', wallet: d.wallet || null };
      S.dp = P;
      const hist = txs().filter((r) => r.debtId === d.id).sort((a, b) => b.date.localeCompare(a.date));
      // meses com parcela ainda em aberto (atrasadas primeiro, depois as próximas)
      const abertos = []; const left = d.total - d.pagas;
      for (let k = debtStart(d), i = 0; abertos.length < Math.min(left, 8) && i < 120; k = M.addMonths(k, 1), i++) if (!debtPaidIn(d, k)) abertos.push(k);
      if (!P.key || !abertos.includes(P.key)) P.key = abertos.find((k) => k >= key) || abertos[0];
      const curPaid = !!paid;
      return `<div class="page form-page">
        <header class="topbar"><button class="icon-btn" data-action="dvBack">‹ Voltar</button>
          <div class="who"><b>${esc(d.emo || '💸')} ${esc(d.name)}</b><small>${esc(d.creditor || 'Dívida')}</small></div>
          <button class="icon-btn" data-action="editDebt" data-id="${esc(d.id)}">Editar</button></header>
        <main class="content">
          <section class="card total ${d.quitada ? 'st-bg-paga' : ''}">
            <span>${d.quitada ? 'Quitada! 🎉' : 'Ainda falta (aprox.)'}</span><strong>${brl(saldoDe(d))}</strong>
            <span class="sub">${d.pagas} de ${d.total} parcelas pagas · parcela ${brl(d.parcela)} · vence dia ${d.dueDay}</span>
          </section>
          <div class="bud-row ${pct >= 80 ? 'ok' : ''}"><div class="bud-bar big"><div style="width:${pct}%"></div></div><small class="bud-note">${pct}% pago</small></div>
          ${d.quitada || !abertos.length ? '' : `${curPaid ? `<p class="small center-t">Parcela de ${M.monthName(key)} paga ${paid.date ? (['Hoje', 'Ontem'].includes(M.dayLabel(paid.date)) ? M.dayLabel(paid.date).toLowerCase() : 'em ' + M.shortDate(M.parse(paid.date))) : ''} ✓</p>` : ''}
            <section class="card"><h3>${curPaid ? 'Adiantar uma parcela' : `Pagar a parcela ${d.pagas + 1}/${d.total}`}</h3>
              <label class="lbl">Qual parcela? <span class="tiny">(do vencimento)</span></label>
              <div class="chips">${btns('dvkey', abertos.map((k) => [k, `${k < key ? '⚠️ ' : ''}dia ${d.dueDay} de ${M.monthName(k).slice(0, 3).toLowerCase()}/${k.slice(2, 4)}`]), P.key)}</div>
              <label class="lbl" for="dvval">Quanto pagou?</label><input class="field money" id="dvval" inputmode="decimal" value="${((P.cents || d.parcela) / 100).toFixed(2).replace('.', ',')}">
              <p class="tiny">Adiantou com desconto? Coloque o valor que saiu da conta. O gasto entra hoje.</p>
              <div class="chips">${btns('dvpay', M.PAYS.map((p) => [p.id, `${p.emo} ${p.nome}`]), P.pay)}</div>
              ${P.pay === 'credito' && cards.length ? `<div class="chips">${btns('dvwallet', cards.map((w) => [w.id, esc(w.name)]), P.wallet)}</div>` : ''}
              ${(P.pay === 'pix' || P.pay === 'debito') && contas.length ? `<div class="chips">${btns('dvwallet', contas.map((w) => [w.id, esc(w.name)]), P.wallet)}</div>` : ''}
            </section>
            <button class="btn primary wide big-save" data-action="dvPagar">✓ Paguei a parcela de ${M.monthName(P.key).toLowerCase()}</button>
            <button class="btn wide" data-action="dvPagar" data-notx="1">✓ Já está lançada: só marcar como paga</button>
            <p class="tiny center-t">Use quando a parcela já veio na fatura do cartão ou no débito automático que você já lançou. Assim não duplica.</p>`}
          ${hist.length ? '<button class="btn wide" data-action="dvUndo">Desfazer a última parcela</button>' : ''}
          <section class="card"><h3>Negociações</h3>
            ${(d.negs || []).length ? (d.negs || []).slice().reverse().map((n) => `<div class="nego"><small>${new Date(n.date).toLocaleDateString('pt-BR')}</small><p>${esc(n.text)}</p></div>`).join('') : '<p class="empty">Anote aqui cada conversa: proposta, desconto, novo valor, protocolo…</p>'}
            <button class="btn wide" data-action="dvNeg">＋ Anotar negociação</button>
          </section>
          ${hist.length ? `<section class="card"><h3>Parcelas pagas</h3>${hist.map((r) => `<div class="hist-row"><span>${M.dayLabel(r.date)} · ${r.debtN}/${d.total}</span><b>${brl(r.cents)}</b></div>`).join('')}</section>` : ''}
        </main></div>`;
    }
    function vDebtForm() {
      const d = S.d;
      const days = Array.from({ length: 31 }, (_, i) => i + 1);
      const v = (c) => c ? (c / 100).toFixed(2).replace('.', ',') : '';
      return `<div class="page form-page">
        <header class="topbar"><button class="icon-btn" data-action="dBack">‹ Voltar</button><div class="who"><b>${d.id ? 'Editar' : 'Nova'} dívida</b></div></header>
        <main class="content"><section class="card">
          <label class="lbl">Tipo</label>
          <div class="seg col3">${btns('dkind', DEBT_KINDS.map(([k, e, t]) => [k, `${e} ${t.split(' (')[0].replace(' e financiamentos', '').replace(' e renegociações', '')}`]), d.kind || 'emprestimo', '')}</div>
          <label class="lbl" for="dname">O que é?</label><input class="field" id="dname" maxlength="30" value="${esc(d.name)}" placeholder="Ex.: Empréstimo, acordo do cartão">
          <label class="lbl" for="dcred">Com quem? (banco, loja, pessoa) <span class="tiny">(opcional)</span></label><input class="field" id="dcred" maxlength="30" value="${esc(d.creditor || '')}" placeholder="Ex.: Nubank, Casas Bahia, tia">
          <div class="chips sugs">${M.BANCOS.map((b) => `<button class="chip sm ${d.creditor === b ? 'on' : ''}" data-action="dbank" data-v="${esc(b)}">${esc(b)}</button>`).join('')}</div>
          ${wallets('conta').length ? `<label class="lbl" for="dwal">Paga com qual conta? <span class="tiny">(opcional)</span></label>
            <select class="field" id="dwal"><option value="">—</option>${wallets('conta').map((w) => `<option value="${esc(w.id)}" ${d.wallet === w.id ? 'selected' : ''}>${esc(w.name)}</option>`).join('')}</select>
            <p class="tiny">A dívida aparece na página dessa conta, e o pagamento já vem com ela escolhida.</p>` : ''}
          ${(() => { const all = planAllItems(M.mkey(new Date())); if (!all.length) return '';
            const auto = debtPlanRef({ ...d, planItem: null }, M.mkey(new Date())); const cur = d.planItem ? `${d.planCat}|${d.planItem}` : '';
            return `<label class="lbl" for="dplan">No planejamento, desconta de qual item?</label>
              <select class="field" id="dplan"><option value="">${auto ? `Automático (${esc(M.cat(auto.cat).nome)} → ${esc(auto.item.trim())})` : 'Nenhum item (só a categoria)'}</option>
              ${all.map((x) => `<option value="${esc(x.cat)}|${esc(x.item)}" ${cur === `${x.cat}|${x.item}` ? 'selected' : ''}>${esc(M.cat(x.cat).emo)} ${esc(M.cat(x.cat).nome)} → ${esc(x.item.trim())}</option>`).join('')}</select>`; })()}
          <label class="lbl" for="dparc">Valor da parcela</label><input class="field money" id="dparc" inputmode="decimal" placeholder="Ex.: 250,00" value="${v(d.parcela)}">
          <div class="two">
            <div><label class="lbl" for="dtot">Total de parcelas</label><input class="field" id="dtot" type="number" inputmode="numeric" min="1" max="600" value="${d.total || ''}" placeholder="Ex.: 12"></div>
            <div><label class="lbl" for="dpag">Já pagas</label><input class="field" id="dpag" type="number" inputmode="numeric" min="0" max="600" value="${d.pagas ?? ''}" placeholder="Ex.: 3"></div>
          </div>
          <div class="two">
            <div><label class="lbl" for="djur">Juros ao mês <span class="tiny">(opcional)</span></label><input class="field" id="djur" inputmode="decimal" value="${d.juros ? String(d.juros).replace('.', ',') : ''}" placeholder="Ex.: 3,5"></div>
            <div><label class="lbl" for="ddue">Vence todo dia</label><select class="field" id="ddue">${days.map((x) => `<option value="${x}" ${d.dueDay === x ? 'selected' : ''}>Dia ${x}</option>`).join('')}</select></div>
          </div>
          <label class="lbl" for="dsaldo">Saldo devedor <span class="tiny">(opcional: o valor pra quitar hoje)</span></label>
          <input class="field money" id="dsaldo" inputmode="decimal" placeholder="Se não souber, deixo parcela × restantes" value="${v(d.saldo)}">
          ${d.id ? '' : `<label class="lbl">Essa dívida…</label>
            <div class="seg">${btns('disnew', [['0', 'Já existia'], ['1', 'Fiz agora']], d.isNew ? '1' : '0', '')}</div>
            <p class="tiny">"Fiz agora" zera o contador de dias sem dívida nova.</p>`}
        </section>
        <button class="btn primary wide big-save" data-action="dsave">Salvar</button>
        ${d.id ? '<button class="btn danger-outline wide" data-action="ddel">Apagar dívida</button>' : ''}
        </main></div>`;
    }
    function readD() {
      if (!S.d) return;
      const g = (id) => document.getElementById(id);
      if (g('dname')) S.d.name = g('dname').value;
      if (g('dcred')) S.d.creditor = g('dcred').value;
      if (g('dwal')) S.d.wallet = g('dwal').value || null;
      if (g('dplan')) { const v = g('dplan').value; const [pc, ...pi] = v.split('|'); S.d.planCat = v ? pc : null; S.d.planItem = v ? pi.join('|') : null; }
      if (g('dparc')) S.d.parcela = M.parseBRL(g('dparc').value);
      if (g('dtot')) S.d.total = Number(g('dtot').value) || 0;
      if (g('dpag')) S.d.pagas = Number(g('dpag').value) || 0;
      if (g('djur')) S.d.juros = parseFloat(String(g('djur').value).replace(',', '.')) || null;
      if (g('ddue')) S.d.dueDay = Number(g('ddue').value);
      if (g('dsaldo')) S.d.saldo = M.parseBRL(g('dsaldo').value) || null;
    }
    const snapD = (d) => JSON.stringify([d.kind, d.planItem || null, d.wallet || null, d.name.trim(), d.creditor, d.parcela, d.total, d.pagas, d.juros, d.dueDay, d.saldo, d.isNew]);

    /* ---------- relatório mensal (pra imprimir/PDF ou mandar) ---------- */
    function vRelatorio() {
      const key = M.mkey(S.month);
      const t = totalsOf(key), prev = totalsOf(M.addMonths(key, -1));
      const bd = budget(key);
      const dl = dueList(key).filter((d) => d.key === key);
      const us = subs(), ds = debts(true).filter((d) => !d.quitada || debtPaidIn(d, key));
      const list = txIn(key).sort((a, b) => a.date.localeCompare(b.date));
      const cats = Object.entries(t.byCat).sort((a, b) => b[1] - a[1]);
      const adm = X.inAdm();
      const td = (v, cls = '') => `<td class="${cls}">${v}</td>`;
      const sit = (d) => d.paid ? (d.other ? 'Paga (pela outra pessoa) ✓' : 'Paga ✓') : d.st.id === 'atrasada' ? '⚠ Atrasada' : 'Pendente';
      return `<div class="page report-page">
        <header class="topbar no-print"><button class="icon-btn" data-action="repBack">‹ Voltar</button>
          <div class="who"><b>Relatório</b><small>${M.monthName(key)}</small></div></header>
        <div class="content no-print">
          ${monthNav()}
          <div class="add-row two-eq"><button class="btn primary" data-action="repPrint">🖨️ Imprimir / salvar PDF</button><button class="btn" data-action="repShare">💬 Mandar resumo</button></div>
          <p class="tiny">Pra PDF: toque em Imprimir e escolha "Salvar como PDF". "Mandar resumo" envia um texto curto pelo WhatsApp.</p>
        </div>
        <article class="report">
          <header class="rep-head"><h1>${adm ? esc(X.ledgerName()) : 'Finanças'} · ${M.monthName(key)} de ${key.slice(0, 4)}</h1>
            <p>${adm ? `Administradas por ${esc(S.cur.name)}. Relatório pra registro e transparência.` : `Perfil: ${esc(S.cur.name)}`} · gerado em ${new Date().toLocaleDateString('pt-BR')}</p></header>
          <section><h2>Resumo</h2><table><tbody>
            <tr><th>Entrou</th>${td(brl(t.inn), 'num')}</tr>
            <tr><th>Saiu</th>${td(brl(t.out), 'num')}</tr>
            <tr><th>${t.inn - t.out < 0 ? 'Ficou negativo' : 'Sobrou'}</th>${td(brl(t.inn - t.out), 'num ' + (t.inn - t.out < 0 ? 'neg' : ''))}</tr>
            ${t.out ? `<tr><th>Gastos essenciais</th>${td(`${brl(t.ess)} (${Math.round(t.ess / t.out * 100)}%)`, 'num')}</tr>` : ''}
            ${prev.out ? `<tr><th>Gastos × mês anterior</th>${td(`${t.out >= prev.out ? '+' : '−'}${brl(Math.abs(t.out - prev.out))} (${prev.out ? Math.round((t.out - prev.out) / prev.out * 100) : 0}%)`, 'num')}</tr>` : ''}
          </tbody></table></section>
          ${bd.has ? `<section><h2>Orçamento: esperado × real</h2><table><thead><tr><th>Categoria</th><th class="num">Esperado</th><th class="num">Real</th><th class="num">Diferença</th></tr></thead><tbody>
            ${bd.inn.map((r) => `<tr><td>↘ ${esc(r.c.nome)} (entrada)</td>${td(brl(r.plan), 'num')}${td(brl(r.real), 'num')}${td(brl(r.real - r.plan), 'num')}</tr>`).join('')}
            ${bd.out.map((r) => `<tr><td>${esc(r.c.nome)}</td>${td(brl(r.plan), 'num')}${td(brl(r.real), 'num')}${td(brl(r.plan - r.real), 'num ' + (r.plan && r.real > r.plan ? 'neg' : ''))}</tr>`).join('')}
            <tr class="tot"><td>Total de gastos</td>${td(brl(bd.planOut), 'num')}${td(brl(bd.realOut), 'num')}${td(brl(bd.planOut - bd.realOut), 'num')}</tr>
          </tbody></table></section>` : ''}
          ${cats.length ? `<section><h2>Gastos por categoria</h2><table><tbody>${cats.map(([c, v]) => `<tr><td>${esc(M.cat(c).nome)}</td>${td(brl(v), 'num')}${td(Math.round(v / t.out * 100) + '%', 'num')}</tr>`).join('')}</tbody></table></section>` : ''}
          ${dl.length ? `<section><h2>Contas do mês</h2><table><thead><tr><th>Conta</th><th>Vence</th><th class="num">Valor</th><th>Situação</th></tr></thead><tbody>
            ${dl.map((d) => `<tr><td>${esc(d.name)}${d.payer ? ` <small>(${esc(d.payer)})</small>` : ''}</td>${td(M.shortDate(d.due))}${td(brl(d.other ? d.cents : d.mine), 'num')}${td(sit(d))}</tr>`).join('')}
          </tbody></table></section>` : ''}
          ${us.length ? `<section><h2>Assinaturas</h2><table><tbody>${us.map((u) => `<tr><td>${esc(u.name)}</td>${td(`${brl(u.cents)}/${u.cycle === 'anual' ? 'ano' : 'mês'}`, 'num')}</tr>`).join('')}
            <tr class="tot"><td>Total</td>${td(`${brl(us.reduce((a, u) => a + subMonthly(u), 0))}/mês · ${brl(us.reduce((a, u) => a + subYearly(u), 0))}/ano`, 'num')}</tr></tbody></table></section>` : ''}
          ${ds.length ? `<section><h2>Dívidas</h2><table><thead><tr><th>Dívida</th><th class="num">Parcelas</th><th class="num">Ainda falta</th></tr></thead><tbody>
            ${ds.map((d) => `<tr><td>${esc(d.name)}</td>${td(`${d.pagas}/${d.total}`, 'num')}${td(d.quitada ? 'quitada' : brl(saldoDe(d)), 'num')}</tr>`).join('')}</tbody></table></section>` : ''}
          <section><h2>Todos os lançamentos (${list.length})</h2>
            ${list.length ? `<table class="small-t"><thead><tr><th>Data</th><th>Descrição</th><th>Pagamento</th><th class="num">Valor</th></tr></thead><tbody>
              ${list.map((r) => `<tr><td>${M.shortDate(M.parse(r.date))}</td><td>${esc(r.desc || M.cat(r.cat).nome)}${r.desc ? ` <small>· ${esc(M.cat(r.cat).nome)}</small>` : ''}</td><td>${esc(r.pay ? M.pay(r.pay).nome : '—')}</td>${td((r.dir === 'out' ? '−' : '+') + brl(r.cents), 'num ' + (r.dir === 'out' ? 'neg' : 'pos'))}</tr>`).join('')}
            </tbody></table>` : '<p>Nenhum lançamento no mês.</p>'}</section>
          <footer class="rep-foot">Finanças da Casa · dados guardados só no celular · nada conectado ao banco</footer>
        </article>
        <div class="no-print">${X.nav('extrato')}</div></div>`;
    }
    function repText() {
      const key = M.mkey(S.month);
      const t = totalsOf(key);
      const cats = Object.entries(t.byCat).sort((a, b) => b[1] - a[1]).slice(0, 3);
      const dl = dueList(key).filter((d) => d.key === key);
      const bd = budget(key);
      return [`📊 ${X.ledgerName()} · ${M.monthName(key)}/${key.slice(0, 4)}`,
        `Entrou: ${brl(t.inn)}`, `Saiu: ${brl(t.out)}`, `${t.inn - t.out < 0 ? 'Ficou negativo' : 'Sobrou'}: ${brl(t.inn - t.out)}`,
        cats.length ? `Maiores gastos: ${cats.map(([c, v]) => `${M.cat(c).nome} ${brl(v)}`).join(', ')}` : '',
        bd.has ? `Orçamento de gastos: ${brl(bd.realOut)} de ${brl(bd.planOut)}` : '',
        dl.length ? `Contas: ${dl.filter((d) => d.paid).length} pagas, ${dl.filter((d) => !d.paid).length} pendentes` : '',
        '(Finanças da Casa)'].filter(Boolean).join('\n');
    }

    /* ---------- telas de assinaturas ---------- */
    function vSubs() {
      const us = subs();
      const mon = us.reduce((a, u) => a + subMonthly(u), 0), yr = us.reduce((a, u) => a + subYearly(u), 0);
      return `<div class="page">
        <header class="topbar"><button class="icon-btn" data-action="subsBack">‹ Voltar</button>
          <div class="who"><b>Assinaturas</b><small>${esc(X.ledgerName())}</small></div></header>
        <main class="content">
          ${X.ledgerBar()}
          <section class="card total"><span>Você paga em assinaturas</span><strong>${brl(mon)} <small class="per">/mês</small></strong>
            <span class="sub">${brl(yr)} por ano${us.length ? ` · ${us.length} assinatura(s)` : ''}</span></section>
          <button class="btn primary wide add-top" data-action="newSub">＋ Nova assinatura</button>
          <section class="card"><h3>Minhas assinaturas</h3>
            ${us.length ? us.map((u) => {
              const nx = nextCharge(u), td = trialDays(u);
              return `<button class="w-row" data-action="editSub" data-id="${esc(u.id)}"><span class="w-ico">${esc(u.emo || '📺')}</span>
                <span class="tx-mid"><b>${esc(u.name)}</b><small>${brl(u.cents)}/${u.cycle === 'anual' ? 'ano' : 'mês'}${u.cycle === 'anual' ? ` (≈ ${brl(subMonthly(u))}/mês)` : ` · ${brl(subYearly(u))}/ano`}${nx ? ` · próxima ${M.shortDate(M.parse(nx))}` : ''}</small>
                ${td !== null ? `<small class="trial ${td <= 3 ? 'hot' : ''}">⏳ Teste grátis até ${M.shortDate(M.parse(u.trialEnd))} · ${td === 0 ? 'acaba hoje' : `faltam ${td} dia(s)`}</small>` : ''}</span><span class="chev">›</span></button>`;
            }).join('') : '<p class="empty">Netflix, Spotify, academia… cadastre e veja quanto somam por mês e por ano.</p>'}
</section>
          ${us.length ? '<p class="tiny">Com "lançar sozinho" ligado, cada cobrança entra no extrato no dia certo (e na fatura, se for no cartão).</p>' : ''}
        </main>${X.nav('home')}</div>`;
    }
    function vSubForm() {
      const u = S.u;
      const days = Array.from({ length: 31 }, (_, i) => i + 1);
      const months = Array.from({ length: 12 }, (_, i) => i + 1);
      const cards = wallets('cartao'), contas = wallets('conta');
      return `<div class="page form-page">
        <header class="topbar"><button class="icon-btn" data-action="uBack">‹ Voltar</button><div class="who"><b>${u.id ? 'Editar' : 'Nova'} assinatura</b></div></header>
        <main class="content"><section class="card">
          ${u.id ? '' : `<label class="lbl">Atalhos</label><div class="chips sugs">${SUB_SUG.map(([n, e]) => `<button class="chip sm" data-action="usug" data-v="${esc(n)}">${e} ${esc(n)}</button>`).join('')}</div>`}
          <label class="lbl" for="uname">Nome</label>
          <div class="row"><span class="emo-badge">${esc(u.emo)}</span><input class="field" id="uname" maxlength="30" value="${esc(u.name)}" placeholder="Ex.: Netflix"></div>
          <label class="lbl">Cobra…</label>
          <div class="seg">${btns('ucycle', [['mensal', 'Todo mês'], ['anual', 'Uma vez por ano']], u.cycle, '')}</div>
          <label class="lbl" for="uval">Valor ${u.cycle === 'anual' ? 'por ano' : 'por mês'}</label>
          <input class="field money" id="uval" inputmode="decimal" placeholder="Ex.: 55,90" value="${u.cents ? (u.cents / 100).toFixed(2).replace('.', ',') : ''}">
          <div class="two">
            <div><label class="lbl" for="uday">Dia da cobrança</label><select class="field" id="uday">${days.map((d) => `<option value="${d}" ${u.day === d ? 'selected' : ''}>Dia ${d}</option>`).join('')}</select></div>
            ${u.cycle === 'anual' ? `<div><label class="lbl" for="umonth">Mês</label><select class="field" id="umonth">${months.map((m) => `<option value="${m}" ${u.month === m ? 'selected' : ''}>${M.monthName(`2026-${String(m).padStart(2, '0')}`)}</option>`).join('')}</select></div>` : ''}
          </div>
          <label class="lbl">Paga com</label>
          <div class="chips">${btns('upay', M.PAYS.map((p) => [p.id, `${p.emo} ${p.nome}`]), u.pay)}</div>
          ${u.pay === 'credito' && cards.length ? `<div class="chips">${btns('uwallet', cards.map((w) => [w.id, esc(w.name)]), u.wallet)}</div>` : ''}
          ${(u.pay === 'pix' || u.pay === 'debito') && contas.length ? `<div class="chips">${btns('uwallet', contas.map((w) => [w.id, esc(w.name)]), u.wallet)}</div>` : ''}
          <label class="lbl">Está no teste grátis?</label>
          <div class="seg">${btns('utrial', [['0', 'Não'], ['1', 'Sim']], u.trial ? '1' : '0', '')}</div>
          ${u.trial ? `<label class="lbl" for="utrialEnd">Teste grátis acaba em</label><input type="date" class="field" id="utrialEnd" value="${esc(u.trialEnd || '')}">
            <p class="tiny">Eu aviso 3 dias antes, pra dar tempo de cancelar se não quiser.</p>` : ''}
          <label class="lbl">Lançar a cobrança sozinho no extrato?</label>
          <div class="seg">${btns('uauto', [['1', 'Sim'], ['0', 'Não']], u.auto === false ? '0' : '1', '')}</div>
        </section>
        <button class="btn primary wide big-save" data-action="usave">Salvar</button>
        ${u.id ? '<button class="btn danger-outline wide" data-action="udel">Cancelei esta assinatura</button>' : ''}
        </main></div>`;
    }
    function readU() {
      if (!S.u) return;
      const g = (id) => document.getElementById(id);
      if (g('uname')) S.u.name = g('uname').value;
      if (g('uval')) S.u.cents = M.parseBRL(g('uval').value);
      if (g('uday')) S.u.day = Number(g('uday').value);
      if (g('umonth')) S.u.month = Number(g('umonth').value);
      if (g('utrialEnd')) S.u.trialEnd = g('utrialEnd').value || null;
    }
    const snapU = (u) => JSON.stringify([u.name.trim(), u.cents, u.cycle, u.day, u.month, u.pay, u.wallet, u.trial, u.trialEnd, u.auto, u.emo]);

    /* ---------- telas de contas fixas ---------- */
    function vContas() {
      const key = M.mkey(S.month);
      const list = bills();
      const dl = dueList(key);
      const falta = dl.filter((d) => !d.paid && !d.other).reduce((a, d) => a + d.mine, 0);
      const pago = dl.filter((d) => d.paid && !d.other).reduce((a, d) => a + d.mine, 0);
      const payerNames = [...new Set(list.filter((b) => b.payer === 'outro').map((b) => b.payerName || 'Outra pessoa'))];
      return `<div class="page">
        <header class="topbar"><button class="icon-btn" data-action="tab" data-v="home">‹ Início</button>
          <div class="who"><b>Contas do mês</b><small>${esc(X.ledgerName())}</small></div></header>
        <main class="content">
          ${X.ledgerBar()}
          ${monthNav()}
          <section class="sum3 two-col">
            <div class="${falta ? 'neg-box' : ''}"><small>Falta pagar</small><b class="${falta ? 'neg' : ''}">${brl(falta)}</b></div>
            <div><small>Já pago</small><b class="pos">${brl(pago)}</b></div>
          </section>
          <button class="btn primary wide add-top" data-action="newBill">＋ Nova conta fixa</button>
          ${simple() ? '' : '<button class="btn wide" data-action="goCaixa2">📅 O dinheiro dá? Ver os próximos dias</button>'}
          <p class="tiny">Contam só as contas que você paga (e a sua parte das divididas).</p>
          <section class="card"><h3>Checklist</h3>
            ${dl.length ? `<div class="tx-list">${dl.map(dueRow).join('')}</div><p class="tiny">Toque numa conta pra marcar como paga ou informar o valor que chegou.</p>`
              : '<p class="empty">Nenhuma conta neste mês.</p>'}
          </section>
          <section class="card"><h3>Minhas contas fixas</h3>
            ${list.length ? list.map((b) => `<button class="w-row" data-action="editBill" data-id="${esc(b.id)}"><span class="w-ico" aria-hidden="true">${esc(b.emo || '🧾')}</span>
              <span class="tx-mid"><b>${esc(b.name)}</b><small>${b.kind === 'fixa' ? `Fixa · ${brl(b.cents)}` : `Varia · média ~${brl(billAvg(b, key))}`} · vence dia ${b.dueDay}${payerLabel(b) ? ' · ' + esc(payerLabel(b)) : ''}</small></span><span class="chev">›</span></button>`).join('')
              : '<p class="empty">Aluguel, luz, água, internet… cadastre uma vez e ela aparece todo mês.</p>'}
            <button class="btn wide" data-action="goSubs">📺 Assinaturas (Netflix, Spotify…)</button>
          </section>
          ${list.length ? `<section class="card"><h3>Lembretes</h3>
            ${payerNames.map((n) => `<button class="btn wide" data-action="icsFor" data-v="${esc(n)}">📅 Mandar lembretes pra ${esc(n)}</button>`).join('')}
            <p class="small">Manda os vencimentos pro <b>Google Agenda</b>: ele avisa 3 dias antes e no dia, mesmo com este app fechado.</p>
            <button class="btn primary wide" data-action="ics">📅 Mandar pro Google Agenda</button></section>` : ''}
        </main>${X.nav('home')}</div>`;
    }

    function vBillForm() {
      const b = S.b;
      const days = Array.from({ length: 31 }, (_, i) => i + 1);
      const outCats = M.cats('out');
      return `<div class="page form-page">
        <header class="topbar"><button class="icon-btn" data-action="bBack">‹ Voltar</button>
          <div class="who"><b>${b.id ? 'Editar' : 'Nova'} conta fixa</b></div></header>
        <main class="content">
          <section class="card">
            ${b.id ? '' : `<label class="lbl">Atalhos</label><div class="chips sugs">${BILL_SUG.map(([n, e]) => `<button class="chip sm" data-action="bsug" data-v="${esc(n)}">${e} ${esc(n)}</button>`).join('')}</div>`}
            <label class="lbl" for="bname">Nome</label>
            <div class="row"><span class="emo-badge">${esc(b.emo)}</span><input class="field" id="bname" maxlength="30" value="${esc(b.name)}" placeholder="Ex.: Aluguel"></div>
            <label class="lbl">O valor…</label>
            <div class="seg">${btns('bkind', [['fixa', 'É sempre o mesmo'], ['variavel', 'Muda todo mês']], b.kind, '')}</div>
            <label class="lbl" for="bval">${b.kind === 'fixa' ? 'Valor' : 'Valor médio (uma estimativa)'}</label>
            <input class="field money" id="bval" inputmode="decimal" placeholder="Ex.: 150,00" value="${b.cents ? (b.cents / 100).toFixed(2).replace('.', ',') : ''}">
            ${b.kind === 'variavel' ? '<p class="tiny">Com o tempo, o app usa a média dos últimos 3 meses e pede o valor real quando a conta chegar.</p>' : ''}
            <label class="lbl" for="bdue">Vence todo dia</label>
            <select class="field" id="bdue">${days.map((d) => `<option value="${d}" ${b.dueDay === d ? 'selected' : ''}>Dia ${d}</option>`).join('')}</select>
            <label class="lbl" for="bcat">Categoria</label>
            <select class="field" id="bcat">${outCats.map((c) => `<option value="${esc(c.id)}" ${b.cat === c.id ? 'selected' : ''}>${esc(c.emo)} ${esc(c.nome)}</option>`).join('')}</select>
            ${(() => { const pr = planRec(M.mkey(new Date())); const opts = [];
              if (pr && pr.items) Object.entries(pr.items).forEach(([k, its]) => { if (!k.startsWith('in:')) its.forEach((it) => { if ((it.name || '').trim()) opts.push([k, it.name]); }); });
              if (!opts.length) return '';
              const auto = billPlanRef({ ...b, planItem: null }, M.mkey(new Date()));
              const cur = b.planItem ? `${b.planCat}|${b.planItem}` : '';
              return `<label class="lbl" for="bplan">No planejamento, desconta de qual item?</label>
                <select class="field" id="bplan"><option value="">${auto ? `Automático (${esc(M.cat(auto.cat).nome)} → ${esc(auto.item.trim())})` : 'Nenhum item (só a categoria)'}</option>
                ${opts.map(([k, n]) => `<option value="${esc(k)}|${esc(n)}" ${cur === `${k}|${n}` ? 'selected' : ''}>${esc(M.cat(k).emo)} ${esc(M.cat(k).nome)} → ${esc(n.trim())}</option>`).join('')}</select>
                <p class="tiny">Ex.: TV SKY → Assinaturas → Sky. Quando você pagar, o valor sai desse item no orçamento.</p>`; })()}
            <label class="lbl">É essencial?</label>
            <div class="seg">${btns('bess', [['1', 'Sim'], ['0', 'Não']], b.ess ? '1' : '0', '')}</div>
            <label class="lbl">Quem paga?</label>
            <div class="seg">${btns('bpayer', [['eu', 'Eu'], ['outro', 'Outra pessoa'], ['dividido', 'Dividido']], b.payer || 'eu', '')}</div>
            ${b.payer === 'outro' || b.payer === 'dividido' ? `<label class="lbl" for="bpname">${b.payer === 'outro' ? 'Quem paga' : 'Divide com'}</label>
              <input class="field" id="bpname" maxlength="20" value="${esc(b.payerName || '')}" placeholder="Ex.: Mãe">` : ''}
            ${b.payer === 'outro' ? '<p class="tiny">Ela aparece no seu checklist pra você acompanhar e se planejar, mas não sai do seu dinheiro.</p>' : ''}
            ${b.payer === 'dividido' ? `<label class="lbl" for="bshare">Sua parte</label>
              <select class="field" id="bshare">${[10, 20, 25, 30, 40, 50, 60, 70, 75, 80, 90].map((v) => `<option value="${v}" ${(b.share || 50) === v ? 'selected' : ''}>${v}%</option>`).join('')}</select>
              <p class="tiny">Só a sua parte entra no seu "falta pagar", no extrato e no orçamento.</p>` : ''}
          </section>
          <button class="btn primary wide big-save" data-action="bsave">Salvar</button>
          ${b.id ? '<button class="btn danger-outline wide" data-action="bdel">Apagar conta fixa</button>' : ''}
        </main></div>`;
    }

    function vBillPay() {
      const P = S.bp;
      const b = S.recs.find((r) => r.id === P.bill);
      if (!b) return vContas();
      const i = billInst(b, P.key);
      const paid = i.st.id === 'paga';
      const tx = paid && i.bp.txId ? S.recs.find((r) => r.id === i.bp.txId) : null;
      const cards = wallets('cartao'), contas = wallets('conta');
      const hist = S.recs.filter((r) => r.type === 'billpay' && r.bill === b.id && r.cents > 0).sort((x, y) => y.key.localeCompare(x.key)).slice(0, 6);
      return `<div class="page form-page">
        <header class="topbar"><button class="icon-btn" data-action="bpBack">‹ Voltar</button>
          <div class="who"><b>${esc(b.emo || '🧾')} ${esc(b.name)}</b><small>Conta de ${M.monthName(P.key)} · vence ${M.shortDate(i.due)}</small></div>
          <button class="icon-btn" data-action="editBill" data-id="${esc(b.id)}">Editar</button></header>
        <main class="content">
          <section class="card total ${paid ? 'st-bg-paga' : i.st.id === 'atrasada' ? 'st-bg-atrasada' : ''}">
            <span class="st st-${i.st.id}">${esc(i.st.label)}</span>
            <strong>${i.estimated ? '~' : ''}${brl(i.cents)}</strong>
            <span class="sub">${i.estimated ? 'Valor estimado pela média. Quando a conta chegar, coloque o valor real.' : b.kind === 'fixa' ? 'Valor fixo' : 'Valor real deste mês'}</span>
          </section>
          ${b.payer && b.payer !== 'eu' ? `<p class="payer-box">${b.payer === 'outro' ? `👤 Quem paga esta conta é <b>${esc(b.payerName || 'outra pessoa')}</b>. Você só acompanha.` : `🤝 Dividida com <b>${esc(b.payerName || 'outra pessoa')}</b>. Sua parte: <b>${b.share || 50}%</b> = ${brl(i.mine)}.`}</p>` : ''}
          ${paid ? `<p class="small center-t">Paga ${tx ? `em ${M.dayLabel(tx.date).toLowerCase()} com ${M.pay(tx.pay).nome}${tx.wallet && wname(tx.wallet) ? ' (' + esc(wname(tx.wallet)) + ')' : ''}` : ''}. O pagamento entrou no extrato como gasto.</p>
            <button class="btn wide" data-action="bunpay">Desmarcar pagamento</button>`
          : `${b.kind === 'variavel' ? `<section class="card arrived ${i.estimated ? '' : 'ok'}"><h3>${i.estimated ? '📬 A conta chegou?' : '📬 Valor da conta deste mês'}</h3>
              <p class="small">${i.estimated ? `Por enquanto é uma estimativa (média: ${brl(i.est)}). Digite o valor que veio na conta:` : 'Esse é o valor real que você informou. Pode corrigir se precisar.'}</p>
              <input class="field money" id="bpval" inputmode="decimal" value="${esc(S.bpVal ?? (i.cents / 100).toFixed(2).replace('.', ','))}">
              <button class="btn wide" data-action="bpvalue">Salvar o valor (ainda não paguei)</button></section>` : ''}
            ${b.payer === 'outro' ? `<button class="btn primary wide big-save" data-action="bpayOther">✓ ${esc(b.payerName || 'Ela')} pagou</button>` : `<section class="card"><h3>Pagar${b.payer === 'dividido' ? ' a sua parte' : ''}</h3>
              ${b.kind === 'variavel' ? '' : `<label class="lbl" for="bpval">Valor desta conta</label>
              <input class="field money" id="bpval" inputmode="decimal" value="${esc(S.bpVal ?? (i.cents / 100).toFixed(2).replace('.', ','))}">`}
              <label class="lbl">Como vai pagar?</label>
              <div class="chips">${btns('bppay', M.PAYS.map((p) => [p.id, `${p.emo} ${p.nome}`]), P.pay)}</div>
              ${P.pay === 'credito' && cards.length ? `<label class="lbl">Qual cartão?</label><div class="chips">${btns('bpwallet', cards.map((w) => [w.id, esc(w.name)]), P.wallet)}</div>` : ''}
              ${(P.pay === 'pix' || P.pay === 'debito') && contas.length ? `<label class="lbl">De qual conta? <span class="tiny">(opcional)</span></label><div class="chips">${btns('bpwallet', contas.map((w) => [w.id, esc(w.name)]), P.wallet)}</div>` : ''}
            </section>
            <button class="btn primary wide big-save" data-action="bpay" ${P.pay ? '' : 'disabled'}>✓ Paguei${b.payer === 'dividido' ? ' a minha parte' : ''}</button>
            ${P.pay ? '' : '<p class="tiny center-t">Escolha como vai pagar</p>'}
            <button class="btn wide" data-action="bpayNoTx">✓ Já está lançada: só marcar como paga</button>
            <p class="tiny center-t">Use quando ela já veio dentro da fatura do cartão ou você já lançou o gasto. Assim não duplica.</p>`}`}
          ${hist.length ? `<section class="card"><h3>Últimos meses</h3>${hist.map((h) => `<div class="hist-row"><span>${M.monthName(h.key)}</span><b>${brl(h.cents)}</b></div>`).join('')}
            <p class="tiny">Na Fase 2 isso vira gráfico.</p></section>` : ''}
        </main></div>`;
    }

    function readB() {
      if (!S.b) return;
      const n = document.getElementById('bname'); if (n) S.b.name = n.value;
      const v = document.getElementById('bval'); if (v) S.b.cents = M.parseBRL(v.value);
      const d = document.getElementById('bdue'); if (d) S.b.dueDay = Number(d.value);
      const c = document.getElementById('bcat'); if (c) S.b.cat = c.value;
      const pl = document.getElementById('bplan'); if (pl) { const [pc, ...pi] = pl.value.split('|'); S.b.planCat = pl.value ? pc : null; S.b.planItem = pl.value ? pi.join('|') : null; if (pl.value) S.b.cat = pc; }
      const pn = document.getElementById('bpname'); if (pn) S.b.payerName = pn.value;
      const sh = document.getElementById('bshare'); if (sh) S.b.share = Number(sh.value);
    }
    const snapB = (b) => JSON.stringify([b.name.trim(), b.kind, b.cents, b.dueDay, b.cat, b.ess, b.emo, b.payer || 'eu', (b.payerName || '').trim(), b.share || 50, b.planItem || null]);

    // Arquivo .ics: cada conta vira 2 eventos mensais (3 dias antes e no dia), às 9h.
    function buildIcs(onlyPayer) {
      const pad = (n) => String(n).padStart(2, '0');
      const dt = (d, h = 9) => `${d.getFullYear()}${pad(d.getMonth() + 1)}${pad(d.getDate())}T${pad(h)}0000`;
      const escI = (t) => String(t).replace(/\\/g, '\\\\').replace(/[,;]/g, (m) => '\\' + m).replace(/\n/g, '\\n');
      const now = new Date();
      const stamp = now.toISOString().replace(/[-:]/g, '').replace(/\.\d+/, '');
      // próxima data que bate com BYMONTHDAY (positivo ou negativo, -1 = último dia)
      const firstOcc = (md) => {
        for (let i = 0; i < 14; i++) {
          const base = new Date(now.getFullYear(), now.getMonth() + i, 1);
          const dim = new Date(base.getFullYear(), base.getMonth() + 1, 0).getDate();
          const day = md > 0 ? md : dim + md + 1;
          if (day < 1 || day > dim) continue;
          const d = new Date(base.getFullYear(), base.getMonth(), day);
          if (d >= new Date(now.getFullYear(), now.getMonth(), now.getDate())) return d;
        }
        return now;
      };
      const lines = ['BEGIN:VCALENDAR', 'VERSION:2.0', 'PRODID:-//Financas da Casa//PT-BR', 'CALSCALE:GREGORIAN', 'METHOD:PUBLISH', `X-WR-CALNAME:${escI('Contas - ' + (onlyPayer || X.ledgerName()))}`];
      bills().filter((b) => !onlyPayer || (b.payer === 'outro' && (b.payerName || 'Outra pessoa') === onlyPayer)).forEach((b) => {
        const valor = b.kind === 'fixa' ? brl(b.cents) : `~${brl(billAvg(b, M.mkey(now)))}`;
        const dueMd = b.dueDay > 28 ? -1 : b.dueDay;                  // dia 29-31: usa o último dia do mês
        const preMd = b.dueDay > 28 ? -4 : (b.dueDay > 3 ? b.dueDay - 3 : b.dueDay - 4); // 3 dias antes
        [['due', dueMd, `${b.emo || '🧾'} ${b.name} vence hoje (${valor})`], ['pre', preMd, `⏰ ${b.name} vence em 3 dias (${valor})`]].forEach(([tag, md, title]) => {
          const d = firstOcc(md);
          lines.push('BEGIN:VEVENT', `UID:${b.id}-${tag}@financas-casa`, `DTSTAMP:${stamp}`, `DTSTART:${dt(d)}`, `DTEND:${dt(d, 9).replace(/0000$/, '1500')}`,
            `RRULE:FREQ=MONTHLY;BYMONTHDAY=${md}`, `SUMMARY:${escI(title)}`, `DESCRIPTION:${escI('Lembrete do app Finanças da Casa. Marque como paga no app.')}`,
            'BEGIN:VALARM', 'ACTION:DISPLAY', `DESCRIPTION:${escI(title)}`, 'TRIGGER:PT0M', 'END:VALARM', 'END:VEVENT');
        });
      });
      lines.push('END:VCALENDAR');
      // Padrão do calendário: linhas com no máximo 75 bytes (continua na linha de baixo com um espaço)
      const enc = new TextEncoder();
      const fold = (ln) => {
        const out = []; let cur = ''; let bytes = 0;
        for (const ch of Array.from(ln)) {
          const n = enc.encode(ch).length;
          if (bytes + n > (out.length ? 74 : 75)) { out.push(cur); cur = ''; bytes = 0; }
          cur += ch; bytes += n;
        }
        out.push(cur);
        return out.join('\r\n ');
      };
      return lines.map(fold).join('\r\n') + '\r\n';
    }

    function vWDetail() {
      const w = S.recs.find((r) => r.id === S.wd);
      if (!w) return vCarteira();
      if (w.kind === 'cartao') return vFatura(w);
      const list = monthTx().filter((r) => r.wallet === w.id).sort(sortTx);
      const out = M.sum(list.filter((r) => r.dir === 'out')), inn = M.sum(list.filter((r) => r.dir === 'in'));
      return `<div class="page">
        <header class="topbar"><button class="icon-btn" data-action="wdBack">‹ Voltar</button>
          <div class="who"><b>${esc(w.name)}</b><small>${w.kind === 'cartao' ? `Fecha dia ${w.closeDay} · vence dia ${w.dueDay}` : 'Conta'}</small></div>
          <button class="icon-btn" data-action="editWallet" data-id="${esc(w.id)}">Editar</button></header>
        <main class="content">
          ${monthNav()}
          <section class="card total">
            <span>${w.kind === 'cartao' ? 'Gasto no cartão' : 'Saiu desta conta'} em ${X.monthLabel(S.month).split(' de ')[0].toLowerCase()}</span>
            <strong>${brl(out)}</strong>
            ${inn ? `<span class="sub">Entrou ${brl(inn)}</span>` : ''}
          </section>
          ${w.kind === 'cartao' ? '<p class="tiny">Aqui aparecem as compras feitas no mês. A fatura (fechamento, parcelas e valor que já existia) chega na etapa 3.</p>' : ''}
          <button class="btn primary wide" data-action="novoWallet" data-id="${esc(w.id)}">＋ Lançar ${w.kind === 'cartao' ? 'compra neste cartão' : 'gasto desta conta'}</button>
          ${(() => { const ld = debtsOfWallet(w); if (!ld.length) return '';
            return `<section class="card"><h3>💸 Dívidas ligadas</h3>${ld.map((d) => `<button class="w-row" data-action="openDebt" data-id="${esc(d.id)}"><span class="w-ico">${esc(d.emo || '💸')}</span>
              <span class="tx-mid"><b>${esc(d.name)}</b><small>${d.pagas}/${d.total} pagas · parcela ${brl(d.parcela)} · dia ${d.dueDay}</small></span><b>${brl(saldoDe(d))}</b></button>`).join('')}
              <small class="bud-note">Total: ${brl(ld.reduce((a, d) => a + saldoDe(d), 0))}</small></section>`; })()}
          <section class="card"><h3>Lançamentos</h3>
            ${list.length ? `<div class="tx-list">${list.map(txRow).join('')}</div>` : '<p class="empty">Nada neste mês.</p>'}
          </section>
        </main>${X.nav('carteira')}</div>`;
    }

    function vCatForm() {
      const c = S.c;
      return `<div class="page form-page">
        <header class="topbar"><button class="icon-btn" data-action="cBack">‹ Voltar</button>
          <div class="who"><b>${c.id ? 'Editar' : 'Nova'} categoria</b></div></header>
        <main class="content">
          ${c.id ? '' : `<div class="seg">${btns('cdir', [['out', 'De gasto'], ['in', 'De receita']], c.dir, '')}</div>`}
          <section class="card">
            <div class="cat-prev"><span class="emo">${esc(c.emo)}</span><b>${esc(c.name || 'Sua categoria')}</b></div>
            <label class="lbl" for="cname">Nome</label>
            <input class="field" id="cname" maxlength="24" value="${esc(c.name)}" placeholder="Ex.: Academia, Gasolina, Igreja">
            <label class="lbl">Emoji</label>
            <div class="emoji-grid">${M.EMOJIS.map((e) => `<button class="emo-btn ${c.emo === e ? 'on' : ''}" data-action="cemo" data-v="${e}" aria-label="Emoji ${e}">${e}</button>`).join('')}</div>
            <label class="lbl" for="cemoji">Ou digite outro emoji</label>
            <input class="field emo-in" id="cemoji" maxlength="8" placeholder="🙂">
            ${c.dir === 'out' ? `<label class="lbl">Normalmente é…</label>
              <div class="seg">${btns('cess', [['1', 'Essencial'], ['0', 'Não essencial']], c.ess ? '1' : '0', '')}</div>` : ''}
          </section>
          <button class="btn primary wide big-save" data-action="csave">Salvar categoria</button>
          ${c.id ? '<button class="btn danger-outline wide" data-action="cdel">Apagar categoria</button>' : ''}
        </main></div>`;
    }

    // Categorias da pessoa, para a tela de Ajustes
    function settingsCats() {
      const mine = M.customList();
      return `<section class="card"><h3>Minhas categorias</h3>
        ${mine.length ? mine.map((c) => `<button class="w-row" data-action="editCat" data-id="${esc(c.id)}"><span class="w-ico">${esc(c.emo)}</span>
          <span class="tx-mid"><b>${esc(c.nome)}</b><small>${c.dir === 'in' ? 'Receita' : c.ess ? 'Gasto essencial' : 'Gasto não essencial'}</small></span><span class="chev">›</span></button>`).join('')
          : '<p class="empty">Você ainda não criou nenhuma. As categorias padrão continuam lá.</p>'}
        <button class="btn wide" data-action="newCat">＋ Nova categoria</button></section>`;
    }

    function readC() {
      const n = document.getElementById('cname'); if (n && S.c) S.c.name = n.value;
      const e = document.getElementById('cemoji');
      if (e && e.value.trim() && S.c) {
        const seg = window.Intl && Intl.Segmenter ? [...new Intl.Segmenter('pt', { granularity: 'grapheme' }).segment(e.value.trim())][0].segment : e.value.trim().slice(0, 2);
        S.c.emo = seg;
      }
    }

    function readCP() {
      if (!S.cp) return;
      const v = document.getElementById('cpval'); if (v) S.cp.cents = M.parseBRL(v.value);
      const d = document.getElementById('cpdesc'); if (d) S.cp.desc = d.value;
      const n = document.getElementById('cpnext'); if (n) S.cp.next = Number(n.value) || null;
      const t = document.getElementById('cptot'); if (t) S.cp.total = Number(t.value) || null;
    }

    async function exportIcs(onlyPayer) {
        const file = new File([buildIcs(onlyPayer)], `contas-${(onlyPayer || X.ledgerName()).toLowerCase().normalize('NFD').replace(/[^a-z0-9]+/g, '-')}.ics`, { type: 'text/calendar' });
        let shared = false;
        if (navigator.canShare && navigator.canShare({ files: [file] })) {
          try { await navigator.share({ files: [file], title: onlyPayer ? `Lembretes pra ${onlyPayer}` : 'Contas da casa' }); shared = true; } catch (e) { if (e.name === 'AbortError') return; }
        }
        if (!shared) {
          const url = URL.createObjectURL(file);
          const a = document.createElement('a'); a.href = url; a.download = file.name; document.body.append(a); a.click(); a.remove();
          setTimeout(() => URL.revokeObjectURL(url), 4000);
        }
        if (onlyPayer) {
          await X.modal({ title: `Agora mande pra ${esc(onlyPayer)}`, html: `<ol class="steps">
            <li>Envie o arquivo <b>${esc(file.name)}</b> pra ${esc(onlyPayer)} pelo WhatsApp (se o compartilhar não abriu, ele está em Downloads).</li>
            <li>No celular dela: abrir <b>calendar.google.com</b> → ⚙ Configurações → <b>Importar e exportar</b> → escolher o arquivo.</li></ol>
            <p class="tiny">Ela recebe lembrete 3 dias antes e no dia de cada conta que ela paga.</p>`, buttons: [{ label: 'Entendi', value: true, kind: 'primary' }] });
          return;
        }
        await X.modal({ title: 'Agora, no Google Agenda', html: `<ol class="steps">
            <li>Abra <b>calendar.google.com</b> no navegador (no celular, ative "Site para computador" só nessa hora).</li>
            <li>Engrenagem ⚙ → <b>Configurações</b> → <b>Importar e exportar</b>.</li>
            <li>Escolha o arquivo <b>${esc(file.name)}</b> (fica em Downloads) e toque em <b>Importar</b>.</li></ol>
            <p class="tiny">Cada conta vira 2 lembretes por mês, às 9h: 3 dias antes e no dia. Se mudar alguma conta, mande de novo.</p>`,
          buttons: [{ label: 'Entendi', value: true, kind: 'primary' }] });
      
    }

    function keepBpVal() { const v = document.getElementById('bpval'); if (v) S.bpVal = v.value; }

    function readW() {
      const n = document.getElementById('wname');
      if (n) S.w.name = n.value;
      const c = document.getElementById('wclose'), d = document.getElementById('wdue');
      if (c) S.w.closeDay = Number(c.value);
      if (d) S.w.dueDay = Number(d.value);
      const lm = document.getElementById('wlimit'); if (lm) S.w.limit = M.parseBRL(lm.value) || null;
    }
    function readF() {
      const d = document.getElementById('fdesc');
      if (d && S.f) S.f.desc = d.value;
    }

    /* ---------- "sair sem salvar?" ---------- */
    const snapF = (f) => JSON.stringify([f.dir, f.cents, f.cat, f.pay, f.wallet, f.ess, f.parcelas, (f.desc || '').trim(), f.date]);
    function fDirty() { if (!S.f) return false; readF(); return S.f0 ? snapF(S.f) !== S.f0 : !!(S.f.cents || S.f.cat || (S.f.desc || '').trim()); }
    function wDirty() { if (!S.w) return false; readW(); return JSON.stringify([S.w.kind, S.w.name.trim(), S.w.closeDay, S.w.dueDay]) !== S.w0; }
    function cDirty() { if (!S.c) return false; readC(); return JSON.stringify([S.c.dir, S.c.name.trim(), S.c.emo, S.c.ess]) !== S.c0; }
    async function leave(dirty, what) {
      if (!dirty) return true;
      return X.modal({ title: 'Sair sem salvar?', html: `<p>Você mexeu ${what} e ainda não tocou em <b>Salvar</b>.</p>`,
        buttons: [{ label: 'Continuar editando', value: false }, { label: 'Sair sem salvar', value: true, kind: 'danger' }] });
    }
    const goBackTo = (v) => X.go(v && !['lancar', 'wallet', 'catform'].includes(v) ? v : 'home');

    /* ---------- ações ---------- */
    const actions = {
      novo(d) { S.fShowDate = false; S.lancReturn = S.view; S.f = newForm(d.dir || 'out'); S.f0 = null; X.go('lancar'); },
      novoWallet(d) {
        const w = S.recs.find((r) => r.id === d.id); if (!w) return;
        S.lancReturn = 'wdetail'; S.f = newForm('out'); S.f0 = null;
        S.f.wallet = w.id; S.f.pay = w.kind === 'cartao' ? 'credito' : (S.f.pay === 'debito' ? 'debito' : 'pix');
        X.go('lancar');
      },
      editTx(d) {
        const r = S.recs.find((x) => x.id === d.id);
        if (!r) return;
        S.lancReturn = S.view;
        S.f = { ...r, parcelas: r.parcelas || 1, desc: r.desc || '', wallet: r.wallet || null };
        S.f0 = snapF(S.f);
        X.go('lancar');
      },
      fdir(d) { readF(); S.f = { ...newForm(d.v), cents: S.f.cents, desc: S.f.desc, date: S.f.date }; X.render(); },
      nk(d) {
        readF();
        const f = S.f, k = d.k;
        if (k === 'del') f.cents = Math.floor(f.cents / 10);
        else if (k === '00') f.cents *= 100;
        else if (k[0] === '+') f.cents += Number(k.slice(1)) * 100;
        else f.cents = f.cents * 10 + Number(k);
        f.cents = Math.min(f.cents, 99999999);
        X.render();
      },
      nclear() { readF(); S.f.cents = 0; X.render(); },
      fcat(d) { readF(); if (S.f.cat !== d.v) S.f.item = undefined; S.f.cat = d.v; S.f.ess = null; X.render(); },
      fShowDate() { readF(); S.fShowDate = true; X.render(); },
      fitem(d) { readF(); S.f.item = d.v || null; if (d.v && !(S.f.desc || '').trim()) S.f.desc = d.v; X.render(); },
      fpay(d) {
        readF();
        S.f.pay = d.v;
        if (d.v === 'dinheiro') S.f.wallet = null;
        const w = S.recs.find((r) => r.id === S.f.wallet);
        if (w && ((d.v === 'credito') !== (w.kind === 'cartao'))) S.f.wallet = null;
        if (d.v === 'credito' && !S.f.wallet) { const cs = wallets('cartao'); if (cs.length === 1) S.f.wallet = cs[0].id; }
        if (d.v !== 'credito') S.f.parcelas = 1;
        X.render();
      },
      fwallet(d) { readF(); S.f.wallet = S.f.wallet === d.v ? null : d.v; X.render(); },
      fparc(d) { readF(); S.f.parcelas = Math.max(1, Math.min(24, S.f.parcelas + Number(d.d))); X.render(); },
      fess(d) { readF(); S.f.ess = d.v === '1'; X.render(); },
      fdate(d) { readF(); S.f.date = d.v; X.render(); },
      async lancBack() {
        if (!(await leave(fDirty(), 'neste lançamento'))) return;
        S.f = null; goBackTo(S.lancReturn);
      },
      async fsave() {
        readF();
        const f = S.f;
        if (!f || !f.cents || !f.cat || (f.dir === 'out' && !f.pay)) return;
        const rec = {
          id: f.id || Sec.uid(), type: 'tx', dir: f.dir, cents: f.cents, cat: f.cat,
          pay: f.dir === 'out' ? f.pay : null, wallet: f.wallet || null,
          ess: f.dir === 'out' ? (f.ess ?? M.cat(f.cat).ess) : null,
          parcelas: f.dir === 'out' && f.pay === 'credito' ? f.parcelas : 1,
          desc: (f.desc || '').trim().slice(0, 60), date: f.date || today(),
          createdAt: f.createdAt || new Date().toISOString(), updatedAt: new Date().toISOString()
        };
        { const its = planItems(rec.dir, rec.cat, rec.date.slice(0, 7));
          const it = f.item === undefined ? itemOf(rec, its) : its.find((x) => nk(x.name) === nk(f.item));
          if (it) rec.item = it.name; else delete rec.item;
          ['billId', 'billKey', 'debtId', 'debtN', 'debtKey', 'subId', 'wishId'].forEach((k) => { if (f[k]) rec[k] = f[k]; }); }
        await put(rec);
        if (rec.dir === 'out') { S.cur.prefs.lastPay = rec.pay; S.cur.prefs.lastWallet = rec.wallet; await X.save(S.cur); }
        const wasEdit = !!f.id;
        if (f.wishId) { const w = S.recs.find((x) => x.id === f.wishId); if (w) { w.status = 'bought'; w.decidedAt = new Date().toISOString(); w.txId = rec.id; await put(w); } }
        S.f = null;
        S.month = new Date(M.parse(rec.date).getFullYear(), M.parse(rec.date).getMonth(), 1);
        if (wasEdit) { goBackTo(S.lancReturn); X.toast('Lançamento atualizado.'); return; }
        const r = reaction(rec);
        const ist = itemStatus(rec);
        { const w = cardOf(rec); if (w) { const k = M.faturaOf(rec.date, w.closeDay, w.dueDay);
          if (k !== rec.date.slice(0, 7)) setTimeout(() => X.toast(`💳 Entra nos gastos de ${M.monthName(rec.date.slice(0, 7)).toLowerCase()} e vai pra fatura de ${M.monthName(k).toLowerCase()} do ${w.name}.`), ist ? 4200 : 1800); } }
        if (ist && ist.it.cents) setTimeout(() => X.toast(`${ist.it.name}: ${brl(ist.real)} de ${brl(ist.it.cents)}${ist.real > ist.it.cents ? ` · passou ${brl(ist.real - ist.it.cents)}` : ` · sobram ${brl(ist.it.cents - ist.real)}`}`), 1800);
        if (S.lancReturn === 'wdetail') { X.go('wdetail'); X.toast(r.fala); return; }
        S.mood = r.mood; S.fala = r.fala; X.go('home');
        if (r.fx === 'celebrate') X.celebrate();
        if (r.fx === 'surprise') setTimeout(() => X.pops(['!?']), 150);
        if (r.fx === 'angry') setTimeout(() => { X.act('angry', 1700); X.pops(['GRRR!'], 'pop bark'); }, 150);
      },
      async fdel() {
        const ok = await X.modal({ title: 'Apagar lançamento?', html: '<p>Ele some do extrato e dos totais. Não dá pra desfazer.</p>',
          buttons: [X.CANCEL, { label: 'Apagar', value: true, kind: 'danger' }] });
        if (!ok) return;
        const bp = S.recs.find((r) => r.type === 'billpay' && r.txId === S.f.id);
        if (bp) await put({ ...bp, paidAt: null, txId: null });
        if (S.f.subId) await put({ id: `ss-${S.f.subId}-${S.f.subKey}`, type: 'subskip', subId: S.f.subId, subKey: S.f.subKey });
        await del(S.f.id);
        S.f = null;
        goBackTo(S.lancReturn);
        X.toast(X.catFala(X.tone(S.cur), 'apagado'));
      },
      xfilter(d) { S.xfilter = d.v; if (d.v === 'in') S.xpay = ''; X.render(); },
      xitem(d) { S.xitem = d.v; X.render(); },
      xcat(d) { S.xitem = ''; S.xcat = d.v; if (d.v) { S.xfilter = 'todos'; S.xpay = ''; } X.go('extrato'); },
      xpay(d) { S.xpay = S.xpay === d.v ? '' : d.v; if (S.xpay) S.xfilter = 'out'; X.render(); },
      openWallet(d) { S.wd = d.id; S.fk = null; S.wdReturn = 'carteira'; X.go('wdetail'); },
      goContas() { X.go('contas'); },
      goDividas() { X.go('dividas'); },
      goCaixinhas() { S.cxReturn = S.view === 'caixa' ? S.cxReturn : S.view; X.go('caixinhas'); },
      cxBack() { X.go(['home', 'mais'].includes(S.cxReturn) ? S.cxReturn : 'home'); },
      openGoal(d) { S.gid = d.id; S.gFala = null; X.go('caixa'); },
      gBack() { S.gFala = null; X.go('caixinhas'); },
      newGoal(d) {
        S.g = { id: null, name: d.sug || '', emo: d.emo || '💰', target: Number(d.target) || 0, deadline: null, start: 0 };
        S.g0 = snapG({ ...S.g, name: '', emo: '💰', target: 0 }); S.gRet = 'caixinhas'; X.go('caixaform');
      },
      editGoal() { const g = S.recs.find((r) => r.id === S.gid); if (!g) return; S.g = { ...g }; S.g0 = snapG(S.g); S.gRet = 'caixa'; X.go('caixaform'); },
      gsug(d) { readG(); S.g.name = d.v; S.g.emo = d.emo; X.render(); },
      gemo(d) { readG(); S.g.emo = d.v; X.render(); },
      async gfBack() { readG(); if (!(await leave(snapG(S.g) !== S.g0, 'nesta caixinha'))) return; S.g = null; X.go(S.gRet || 'caixinhas'); },
      async gsave() {
        readG(); const g = S.g;
        if (!g.name.trim()) return X.toast('Dê um nome, tipo "Viagem".');
        if (!g.target) return X.toast('Coloque quanto quer juntar.');
        const rec = { id: g.id || Sec.uid(), type: 'goal', name: g.name.trim().slice(0, 30), emo: g.emo || '💰', target: g.target, deadline: g.deadline || null,
          createdAt: g.createdAt || new Date().toISOString(), doneAt: g.doneAt || null };
        await put(rec);
        if (!g.id && g.start) await addGoalMove(rec.id, g.start, 'já tinha guardado');
        const cur = S.recs.find((r) => r.id === rec.id);
        if (cur.doneAt && savedOf(cur) < cur.target) { cur.doneAt = null; await put(cur); }
        if (!cur.doneAt && savedOf(cur) >= cur.target && savedOf(cur) > 0) { cur.doneAt = new Date().toISOString(); await put(cur); }
        S.g = null; S.gid = rec.id; S.gFala = null; X.go('caixa'); X.toast(g.id ? 'Caixinha atualizada.' : 'Caixinha criada!');
      },
      async gdel() {
        const n = goalMoves(S.g.id).length;
        const ok = await X.modal({ title: `Apagar "${esc(S.g.name)}"?`, html: `<p>Apaga a caixinha e ${n} movimento(s) anotados. O dinheiro de verdade não some, é só a anotação.</p>`,
          buttons: [X.CANCEL, { label: 'Apagar', value: true, kind: 'danger' }] });
        if (!ok) return;
        for (const m of goalMoves(S.g.id)) await del(m.id);
        await del(S.g.id); S.g = null; S.gid = null; X.go('caixinhas');
      },
      async gMove(d) {
        const g = S.recs.find((r) => r.id === S.gid); if (!g) return;
        const add = d.v === '1';
        const r = await X.modal({ title: add ? `Guardar em ${esc(g.name)}` : `Tirar de ${esc(g.name)}`, html: add ? '<p>Quanto você separou?</p>' : `<p>Tem ${brl(savedOf(g))} guardado. Quanto vai tirar?</p>`,
          input: 'Ex.: 50,00', buttons: [X.CANCEL, { label: add ? 'Guardar' : 'Tirar', value: true, kind: 'primary' }] });
        if (!r || !r.value) return;
        let c = M.parseBRL(r.text || '');
        if (!c) return X.toast('Digite um valor, tipo 50,00.');
        if (!add) c = -Math.min(c, savedOf(g));
        const before = pctOf(g);
        const res = await addGoalMove(g.id, c, '');
        const after = pctOf(g);
        if (!add) S.gFala = tf('tirou');
        else if (res === 'done' || after >= 100) { S.gFala = tf('s100'); X.celebrate(); }
        else if (stageOf(after) !== stageOf(before)) { S.gFala = tf(stageOf(after)); if (after >= 25) X.celebrate(); }
        else S.gFala = null;
        X.render(); X.toast(add ? `${brl(c)} guardado.` : `${brl(-c)} tirado.`);
      },
      async gMoveDel(d) {
        const ok = await X.modal({ title: 'Apagar esse movimento?', html: '<p>Só a anotação. Use se lançou errado.</p>', buttons: [X.CANCEL, { label: 'Apagar', value: true, kind: 'danger' }] });
        if (!ok) return;
        await del(d.id);
        const g = S.recs.find((r) => r.id === S.gid);
        if (g && g.doneAt && savedOf(g) < g.target) { g.doneAt = null; await put(g); }
        S.gFala = null; X.render();
      },
      goInvestir() {
        S.invReturn = S.view; S.sim = null; X.go('investir');
        const t = taxa(); const last = t.checkedAt ? (Date.now() - new Date(t.checkedAt).getTime()) : Infinity;
        if (navigator.onLine !== false && last > 12 * 3600 * 1000) buscarTaxa(false).then((ok) => { if (ok && S.view === 'investir') { readSim(); X.render(); } });
      },
      invBack() { X.go(['home', 'mais', 'caixinhas'].includes(S.invReturn) ? S.invReturn : 'mais'); },
      invTab(d) { readSim(); S.invTab = d.v; X.render(); },
      simMeses(d) { readSim(); S.sim.meses = Number(d.v); X.render(); },
      simPct(d) { readSim(); S.sim.pct = Number(d.v); X.render(); },
      simCalc() { readSim(); X.render(); },
      async taxaAtualizar() { readSim(); await buscarTaxa(true); X.render(); },
      async taxaManual() {
        readSim();
        const r = await X.modal({ title: 'Qual a taxa Selic hoje?', html: '<p>Em % ao ano. Você acha no site do Banco Central (bcb.gov.br) ou em notícias. Ex.: 13,75</p>', input: 'Ex.: 13,75',
          buttons: [X.CANCEL, { label: 'Usar essa', value: true, kind: 'primary' }] });
        if (!r || !r.value) return;
        const v = parseFloat(String(r.text || '').replace('%', '').replace(',', '.'));
        if (!(v > 0 && v < 100)) return X.toast('Digite só o número, tipo 13,75.');
        S.cur.prefs.taxa = { selic: v, data: today(), fonte: 'manual', checkedAt: new Date().toISOString() };
        await X.save(S.cur); X.render(); X.toast('Taxa guardada.');
      },
      async startBal() {
        const key = M.mkey(S.month); const cur = (S.cur.prefs.startBal || {})[key];
        const r = await X.modal({ title: `Quanto você tinha no dia 1º de ${M.monthName(key).toLowerCase()}?`, html: '<p>Some o que tinha nas contas no começo do mês (sem contar limite). Assim o "Você tem agora" fica igual ao banco.</p><p class="tiny">Deixe em branco pra tirar.</p>',
          input: cur !== undefined ? (cur / 100).toFixed(2).replace('.', ',') : 'Ex.: 350,00', buttons: [X.CANCEL, { label: 'Salvar', value: true, kind: 'primary' }] });
        if (!r || !r.value) return;
        const t = String(r.text || '').trim(); const sb = { ...(S.cur.prefs.startBal || {}) };
        if (!t) delete sb[key]; else { const neg = t.startsWith('-'); const c = M.parseBRL(t.replace('-', '')); sb[key] = neg ? -c : c; }
        S.cur.prefs.startBal = sb; await X.save(S.cur); X.render();
      },
      async limGoal() {
        const r = await X.modal({ title: 'Meta de limite total', html: '<p>Somando todos os cartões. Ex.: 25.000,00</p>', input: 'Ex.: 25.000,00', buttons: [X.CANCEL, { label: 'Salvar', value: true, kind: 'primary' }] });
        if (!r || !r.value) return;
        S.cur.prefs.limitGoal = M.parseBRL(r.text || '') || 0; await X.save(S.cur); X.render();
      },
      goCaixa2() { if (S.view !== 'incform') S.cx2Return = S.view; X.go('caixa2'); },
      cx2Back() { X.go(['home', 'mais', 'contas'].includes(S.cx2Return) ? S.cx2Return : 'home'); },
      async cxCard(d) {
        const cards = wallets('cartao'); if (!cards.length) return;
        const rec = S.recs.find((x) => x.id === d.id); if (!rec) return;
        const r = await X.modal({ title: `Pagar ${esc(rec.name)} no crédito?`, html: `<p>O valor sai do dia de hoje e vai pra data de vencimento da fatura.</p>
            <p class="small">${d.kind === 'bill' ? 'Vale pra <b>todo mês</b> (ex.: Sky, Sinaf que debitam no cartão). ' : ''}Tem taxa? Algumas contas cobram pra pagar no cartão (boleto costuma ter). Se não tiver, deixe em branco.</p>`,
          input: 'Taxa (opcional), ex.: 45,00', buttons: [X.CANCEL, ...cards.map((w) => ({ label: `💳 ${esc(w.name)}`, value: w.id, kind: 'primary' }))] });
        if (!r || !r.value) return;
        rec.cardPay = r.value; rec.cardFee = M.parseBRL(r.text || '') || 0; await put(rec); X.render();
        const w = S.recs.find((x) => x.id === r.value);
        X.toast(`Agora ${rec.name} vai pro ${w.name}.${rec.cardFee ? ` Taxa de ${brl(rec.cardFee)} somada.` : ''}`);
      },
      async cxUncard(d) {
        const rec = S.recs.find((x) => x.id === d.id); if (!rec) return;
        delete rec.cardPay; delete rec.cardFee; await put(rec); X.render(); X.toast(`${rec.name} voltou pra ser paga pela conta.`);
      },
      cxWin(d) { S.cxWin = d.v === 'fim' ? 'fim' : Number(d.v); X.render(); },
      async cxSaldo() {
        const r = await X.modal({ title: 'Quanto você tem hoje?', html: '<p>Some o saldo das suas contas (Nubank, Santander…), sem contar limite do cartão nem o que ainda vai entrar hoje.</p>', input: 'Ex.: 1.521,00',
          buttons: [X.CANCEL, { label: 'Salvar', value: true, kind: 'primary' }] });
        if (!r || !r.value) return;
        const t = String(r.text || '').trim(); const neg = t.startsWith('-');
        const c = M.parseBRL(t.replace('-', ''));
        S.cur.prefs.caixa = { cents: neg ? -c : c, date: today() }; await X.save(S.cur); X.render();
      },
      incNew() { S.inc = { id: null, type: 'inc', name: '', cents: 0, day: 15, once: false, date: today() }; S.inc0 = JSON.stringify(S.inc); X.go('incform'); },
      expNew() { S.inc = { id: null, type: 'exp', name: '', cents: 0, date: today() }; S.inc0 = JSON.stringify(S.inc); X.go('incform'); },
      incEdit(d) { const r = S.recs.find((x) => x.id === d.id); if (!r) return; S.inc = { ...r }; S.inc0 = JSON.stringify(S.inc); X.go('incform'); },
      expEdit(d) { const r = S.recs.find((x) => x.id === d.id); if (!r) return; S.inc = { ...r }; S.inc0 = JSON.stringify(S.inc); X.go('incform'); },
      incOnce(d) { readInc(); S.inc.once = d.v === '1'; X.render(); },
      async incBack() { readInc(); if (!(await leave(JSON.stringify(S.inc) !== S.inc0, 'aqui'))) return; S.inc = null; X.go('caixa2'); },
      async incSave() {
        readInc(); const r = S.inc;
        if (!r.name.trim()) return X.toast('Dê um nome.');
        if (!r.cents) return X.toast('Coloque o valor.');
        const rec = r.type === 'exp' ? { id: r.id || Sec.uid(), type: 'exp', name: r.name.trim().slice(0, 40), cents: r.cents, date: r.date || today(), cardPay: r.cardPay || null, cardFee: r.cardFee || 0, createdAt: r.createdAt || new Date().toISOString() }
          : { id: r.id || Sec.uid(), type: 'inc', name: r.name.trim().slice(0, 40), cents: r.cents, once: !!r.once, day: r.once ? null : r.day || 1, date: r.once ? r.date || today() : null, createdAt: r.createdAt || new Date().toISOString() };
        await put(rec); S.inc = null; X.go('caixa2'); X.toast('Salvo.');
      },
      async incDel() {
        const ok = await X.modal({ title: 'Apagar?', html: `<p>${esc(S.inc.name)}</p>`, buttons: [X.CANCEL, { label: 'Apagar', value: true, kind: 'danger' }] });
        if (!ok) return; await del(S.inc.id); S.inc = null; X.go('caixa2');
      },
      async expDone(d) {
        const e = S.recs.find((x) => x.id === d.id); if (!e) return;
        const ok = await X.modal({ title: `Pagou ${esc(e.name)}?`, html: `<p>Sai da previsão. Quer lançar ${brl(e.cents)} como gasto agora?</p>`,
          buttons: [X.CANCEL, { label: 'Só tirar da previsão', value: 'hide' }, { label: 'Lançar o gasto', value: 'tx', kind: 'primary' }] });
        if (!ok) return;
        e.done = true; await put(e);
        if (ok === 'tx') { S.lancReturn = 'caixa2'; S.f = newForm('out'); S.f0 = null; S.f.cents = e.cents; S.f.desc = e.name; X.go('lancar'); } else X.render();
      },
      async fatVal(d) {
        const w = S.recs.find((x) => x.id === d.id); if (!w) return;
        const ov = S.recs.find((x) => x.type === 'fatval' && x.wallet === w.id && x.key === d.k);
        const r = await X.modal({ title: `Fatura ${esc(w.name)}`, html: `<p>Qual o valor que aparece no app do banco? (fatura de ${M.monthName(d.k).toLowerCase()})</p>${ov ? '<p class="tiny">Deixe em branco pra voltar a usar o que você lançou.</p>' : ''}`, input: 'Ex.: 2.873,31',
          buttons: [X.CANCEL, { label: 'Usar esse valor', value: true, kind: 'primary' }] });
        if (!r || !r.value) return;
        const c = M.parseBRL(r.text || '');
        if (!c) { if (ov) await del(ov.id); } else await put({ id: (ov && ov.id) || Sec.uid(), type: 'fatval', wallet: w.id, key: d.k, cents: c, createdAt: new Date().toISOString() });
        X.render();
      },
      goRotina() { if (S.view !== 'rotform') S.rotReturn = S.view; X.go('rotina'); },
      rotBack() { X.go(['home', 'mais'].includes(S.rotReturn) ? S.rotReturn : 'home'); },
      rotNew() { S.rot = { id: null, name: '', group: '', day: null, once: false }; S.rot0 = JSON.stringify(S.rot); X.go('rotform'); },
      rotEdit(d) { const r = S.recs.find((x) => x.id === d.id); if (!r) return; S.rot = { ...r }; S.rot0 = JSON.stringify(S.rot); X.go('rotform'); },
      rotGroup(d) { readRot(); S.rot.group = d.v; X.render(); },
      rotOnce(d) { readRot(); S.rot.once = d.v === '1'; X.render(); },
      async rotFBack() { readRot(); if (!(await leave(JSON.stringify(S.rot) !== S.rot0, 'neste lembrete'))) return; S.rot = null; X.go('rotina'); },
      async rotSave() {
        readRot(); const r = S.rot;
        if (!r.name.trim()) return X.toast('Escreva o que fazer.');
        await put({ id: r.id || Sec.uid(), type: 'rot', name: r.name.trim().slice(0, 80), group: (r.group || '').slice(0, 20), day: r.day || null, once: !!r.once, createdAt: r.createdAt || new Date().toISOString() });
        S.rot = null; X.go('rotina'); X.toast('Lembrete salvo.');
      },
      async rotDel() {
        const ok = await X.modal({ title: 'Apagar lembrete?', html: `<p>${esc(S.rot.name)}</p>`, buttons: [X.CANCEL, { label: 'Apagar', value: true, kind: 'danger' }] });
        if (!ok) return;
        for (const x of S.recs.filter((x) => x.type === 'rotdone' && x.rotId === S.rot.id)) await del(x.id);
        await del(S.rot.id); S.rot = null; X.go('rotina');
      },
      async rotToggle(d) {
        const r = S.recs.find((x) => x.id === d.id); if (!r) return;
        const key = M.mkey(new Date()); const dn = rotDone(r, key);
        if (dn) await del(dn.id); else await put({ id: Sec.uid(), type: 'rotdone', rotId: r.id, key, date: today(), createdAt: new Date().toISOString() });
        const l = rotActive(key); X.render();
        if (!dn && l.length && l.every((x) => rotDone(x, key))) { X.celebrate(); X.toast('Rotina do mês completa! 🎉'); }
      },
      async rotModelo(d) {
        const m = ROT_MODELOS[d.v]; if (!m) return;
        const have = new Set(rots().map((r) => nk(r.name)));
        const novos = m.itens.filter(([, n]) => !have.has(nk(n)));
        if (!novos.length) return X.toast('Esse modelo já está todo na sua rotina.');
        const ok = await X.modal({ title: `Adicionar ${m.nome}?`, html: `<p>${novos.length} lembrete(s). Depois você edita ou apaga o que não servir.</p>`, buttons: [X.CANCEL, { label: 'Adicionar', value: true, kind: 'primary' }] });
        if (!ok) return;
        let i = 0;
        for (const [g, n, day, once] of novos) await put({ id: Sec.uid(), type: 'rot', name: n, group: g, day, once, createdAt: new Date(Date.now() + i++).toISOString() });
        X.render(); X.toast(`${novos.length} lembrete(s) adicionados.`);
      },
      async rotIcs() {
        const file = new File([rotIcsText()], 'rotina-do-mes.ics', { type: 'text/calendar' });
        let shared = false;
        if (navigator.canShare && navigator.canShare({ files: [file] })) { try { await navigator.share({ files: [file], title: 'Rotina do mês' }); shared = true; } catch (e) { if (e.name === 'AbortError') return; } }
        if (!shared) { const url = URL.createObjectURL(file); const a = document.createElement('a'); a.href = url; a.download = file.name; document.body.append(a); a.click(); a.remove(); setTimeout(() => URL.revokeObjectURL(url), 4000); }
        await X.modal({ title: 'Lembretes criados', html: '<p>Abra o arquivo <b>.ics</b> com o <b>Google Agenda</b> e salve. Cada lembrete repete todo mês e avisa na véspera.</p><p class="tiny">Dia 29, 30 ou 31 vira dia 28 na agenda, pra não pular fevereiro.</p>', buttons: [{ label: 'Entendi', value: true, kind: 'primary' }] });
      },
      goVontades() { S.vtReturn = S.view; X.go('vontades'); },
      vtBack() { S.wf = null; X.go(['home', 'mais'].includes(S.vtReturn) ? S.vtReturn : 'home'); },
      async wishAdd() {
        const name = (document.getElementById('wname').value || '').trim();
        const cents = M.parseBRL(document.getElementById('wval').value || '');
        const cat = document.getElementById('wcat').value || null;
        S.wf = { name, cents, cat };
        if (!name) return X.toast('Diga o que quer comprar.');
        if (!cents) return X.toast('Coloque quanto custa.');
        const now = new Date();
        await put({ id: Sec.uid(), type: 'wish', name: name.slice(0, 40), cents, cat, status: 'wait', createdAt: now.toISOString(), until: new Date(now.getTime() + WAIT_MS).toISOString() });
        const all = monthTx(); const bal = M.sum(all.filter((r) => r.dir === 'in')) - M.sum(all.filter((r) => r.dir === 'out'));
        S.wf = null; X.render(); X.toast(tf(bal < 0 ? 'wishNewNeg' : 'wishNew'));
      },
      async wishMore(d) { const w = S.recs.find((r) => r.id === d.id); if (!w) return; w.until = new Date(Date.now() + WAIT_MS).toISOString(); await put(w); X.render(); X.toast('Mais 24h. Sem pressa.'); },
      async wishDel(d) { await del(d.id); X.render(); },
      async wishGive(d) {
        const w = S.recs.find((r) => r.id === d.id); if (!w) return;
        w.status = 'gaveup'; w.decidedAt = new Date().toISOString(); await put(w);
        const gs = goals();
        let msg = tf('wishGave', { v: brl(w.cents) });
        if (gs.length) {
          const pick = await X.modal({ title: `Mandar ${brl(w.cents)} pra uma caixinha?`, html: '<p>Se você separar esse dinheiro de verdade, anote aqui:</p>',
            buttons: [...gs.slice(0, 4).map((g) => ({ label: `${g.emo || '💰'} ${esc(g.name)}`, value: g.id })), { label: 'Agora não', value: false }] });
          if (pick) { w.goalId = pick; await put(w); const res = await addGoalMove(pick, w.cents, `desisti de: ${w.name}`); msg += res === 'done' ? ' E a caixinha bateu a meta! 🏁' : ' Foi pra caixinha 🐷'; }
        }
        X.render(); X.celebrate(); X.toast(msg);
      },
      wishBuy(d) {
        const w = S.recs.find((r) => r.id === d.id); if (!w) return;
        S.lancReturn = 'vontades'; S.f = newForm('out'); S.f0 = null;
        S.f.cents = w.cents; S.f.cat = w.cat || null; S.f.desc = w.name; S.f.wishId = w.id;
        X.go('lancar'); X.toast(tf('wishBuy'));
      },
      async wishIcs(d) {
        const w = S.recs.find((r) => r.id === d.id); if (!w) return;
        const file = new File([wishIcsText(w)], `vontade-${w.name.toLowerCase().normalize('NFD').replace(/[^a-z0-9]+/g, '-').slice(0, 20)}.ics`, { type: 'text/calendar' });
        let shared = false;
        if (navigator.canShare && navigator.canShare({ files: [file] })) {
          try { await navigator.share({ files: [file], title: 'Lembrete: vontade de comprar' }); shared = true; } catch (e) { if (e.name === 'AbortError') return; }
        }
        if (!shared) {
          const url = URL.createObjectURL(file); const a = document.createElement('a'); a.href = url; a.download = file.name; document.body.append(a); a.click(); a.remove();
          setTimeout(() => URL.revokeObjectURL(url), 4000);
        }
        await X.modal({ title: 'Lembrete criado', html: '<p>Abra o arquivo <b>.ics</b> (fica em Downloads ou no compartilhar) com o <b>Google Agenda</b> e toque em Salvar. Ele avisa quando passarem as 24h.</p><p class="tiny">Se o celular não abrir direto: calendar.google.com → ⚙ Configurações → Importar e exportar.</p>',
          buttons: [{ label: 'Entendi', value: true, kind: 'primary' }] });
      },
      goRelatorio() { S.repReturn = S.view; X.go('relatorio'); },
      repBack() { X.go(['resumo', 'home', 'extrato'].includes(S.repReturn) ? S.repReturn : 'home'); },
      repPrint() { try { window.print(); } catch (e) { X.toast('Não consegui abrir a impressão neste celular.'); } },
      async repShare() {
        const text = repText();
        if (navigator.share) { try { await navigator.share({ title: 'Resumo do mês', text }); return; } catch (e) { if (e.name === 'AbortError') return; } }
        try { await navigator.clipboard.writeText(text); X.toast('Resumo copiado. Cole no WhatsApp.'); } catch (e) { X.toast('Não consegui copiar.'); }
      },
      openDebt(d) { S.dv = d.id; S.dp = null; S.dvReturn = S.view; X.go('divida'); },
      dvBack() { S.dp = null; X.go(['home', 'contas'].includes(S.dvReturn) ? S.dvReturn : 'dividas'); },
      dvpay(d) { S.dp.pay = d.v; S.dp.wallet = null; if (d.v === 'credito') { const cs = wallets('cartao'); if (cs.length === 1) S.dp.wallet = cs[0].id; } X.render(); },
      dvkey(d) { const v = document.getElementById('dvval'); if (v) S.dp.cents = M.parseBRL(v.value); S.dp.key = d.v; X.render(); },
      dvwallet(d) { S.dp.wallet = S.dp.wallet === d.v ? null : d.v; X.render(); },
      async dvPagar(dd) {
        const d = S.recs.find((r) => r.id === S.dv); if (!d || d.quitada) return;
        const n = d.pagas + 1;
        const vEl = document.getElementById('dvval'); const cents = (vEl && M.parseBRL(vEl.value)) || d.parcela;
        const tk = S.dp.key || M.mkey(new Date());
        const adiant = tk > M.mkey(new Date());
        if (dd && dd.notx) { d.paidKeys = [...new Set([...(d.paidKeys || []), tk])]; }
        else await put({ id: Sec.uid(), type: 'tx', dir: 'out', cents, cat: 'dividas', pay: S.dp.pay, wallet: S.dp.wallet || null, ess: true, parcelas: 1,
          desc: `${d.name} · parcela ${n}/${d.total}${adiant ? ` (adiantada, venc. ${M.monthName(tk).slice(0, 3).toLowerCase()}/${tk.slice(2, 4)})` : ''}`, date: today(), debtId: d.id, debtN: n, debtKey: tk,
          ...(() => { const ref = debtPlanRef(d, today().slice(0, 7)); return ref ? { cat: ref.cat, item: ref.item } : {}; })(),
          createdAt: new Date().toISOString(), updatedAt: new Date().toISOString() });
        S.dp.key = null; S.dp.cents = null;
        const upd = { ...d, pagas: n, quitada: n >= d.total, paidKeys: d.paidKeys, pay: S.dp.pay, wallet: S.dp.wallet || null, saldo: d.saldo ? Math.max(0, d.saldo - d.parcela) : d.saldo };
        if (upd.quitada) upd.quitadaEm = today();
        await put(upd);
        const t = X.tone(S.cur);
        X.render(); X.celebrate();
        const f = d.total - n;
        X.toast(fill(X.catFala(t, upd.quitada ? 'dividaQuitada' : 'parcelaPaga'), { divida: d.name, faltam: f === 1 ? 'Falta 1 parcela' : `Faltam ${f} parcelas` }));
      },
      async dvUndo() {
        const d = S.recs.find((r) => r.id === S.dv); if (!d) return;
        const last = txs().filter((r) => r.debtId === d.id).sort((a, b) => (b.debtN || 0) - (a.debtN || 0))[0];
        if (!last) return;
        const ok = await X.modal({ title: 'Desfazer a última parcela?', html: `<p>A parcela ${last.debtN}/${d.total} sai do extrato e a dívida volta pra ${d.pagas - 1} paga(s).</p>`, buttons: [X.CANCEL, { label: 'Desfazer', value: true, kind: 'danger' }] });
        if (!ok) return;
        await del(last.id);
        await put({ ...d, pagas: Math.max(0, d.pagas - 1), quitada: false, saldo: d.saldo ? d.saldo + d.parcela : d.saldo });
        X.render();
      },
      async dvNeg() {
        const r = await X.modal({ title: 'Anotar negociação', html: '<p>O que foi combinado? Ex.: "Liguei, ofereceram 30% de desconto à vista. Protocolo 12345."</p>', input: 'O que aconteceu…', buttons: [X.CANCEL, { label: 'Salvar', value: true, kind: 'primary' }] });
        if (!r.value || !r.text.trim()) return;
        const d = S.recs.find((x) => x.id === S.dv); if (!d) return;
        await put({ ...d, negs: (d.negs || []).concat([{ date: new Date().toISOString(), text: r.text.trim().slice(0, 300) }]) });
        X.render(); X.toast('Negociação anotada.');
      },
      newDebt() { S.d = { id: null, kind: 'emprestimo', emo: '🏦', name: '', creditor: '', parcela: 0, total: 0, pagas: 0, juros: null, dueDay: 10, saldo: null, isNew: false }; S.d0 = snapD(S.d); S.dReturn = S.view; X.go('debtform'); },
      editDebt(dd) { const d = S.recs.find((r) => r.id === dd.id); if (!d) return; S.d = { ...d }; S.d0 = snapD(S.d); S.dReturn = S.view; X.go('debtform'); },
      disnew(d) { readD(); S.d.isNew = d.v === '1'; X.render(); },
      dbank(d) { readD(); S.d.creditor = S.d.creditor === d.v ? '' : d.v; X.render(); },
      dkind(d) { readD(); S.d.kind = d.v; S.d.emo = (DEBT_KINDS.find((x) => x[0] === d.v) || [])[1] || '💸'; X.render(); },
      async dBack() { readD(); if (!(await leave(snapD(S.d) !== S.d0, 'nesta dívida'))) return; const r = S.dReturn; S.d = null; X.go(r === 'divida' && S.dv ? 'divida' : 'dividas'); },
      async dsave() {
        readD();
        const d = S.d;
        if (!d.name.trim()) return X.toast('Diga o que é, tipo "Empréstimo".');
        if (!d.parcela) return X.toast('Coloque o valor da parcela.');
        if (!d.total || d.pagas > d.total) return X.toast('Confira as parcelas (ex.: 3 pagas de 12).');
        let startKey = d.startKey;
        if (!d.id && d.pagas < d.total) {
          const k = M.mkey(new Date());
          startKey = k;
          if (M.dayIn(k, d.dueDay) < M.parse(today())) {
            const yes = await X.modal({ title: `A parcela de ${M.monthName(k)} já foi paga?`, html: `<p>Ela venceu dia ${d.dueDay}. Se já pagou (e contou nas "já pagas"), ela só volta a aparecer em ${M.monthName(M.addMonths(k, 1))}.</p>`,
              buttons: [{ label: 'Ainda não', value: false }, { label: 'Já paguei', value: true, kind: 'primary' }] });
            if (yes) d.paidKeys = [k];
          }
        }
        const rec = { ...d, startKey, id: d.id || 'd-' + Sec.uid(), type: 'debt', name: d.name.trim().slice(0, 30), creditor: (d.creditor || '').trim().slice(0, 30), emo: d.emo || '💸',
          quitada: d.pagas >= d.total, negs: d.negs || [], createdAt: d.createdAt || new Date().toISOString() };
        await put(rec);
        await fixBillTx(rec.id, true);
        S.d = null; S.dv = rec.id;
        X.go('divida');
        if (!d.id && d.isNew) X.toast(X.tone(S.cur) === 'debochado' ? 'Dívida nova anotada. O contador voltou pro zero, viu?' : 'Anotada. O contador recomeça, sem problema.');
      },
      async ddel() {
        const ok = await X.modal({ title: `Apagar "${esc(S.d.name)}"?`, html: '<p>Ela some da lista. As parcelas já pagas continuam no extrato.</p>', buttons: [X.CANCEL, { label: 'Apagar', value: true, kind: 'danger' }] });
        if (!ok) return;
        await del(S.d.id); S.d = null; S.dv = null; X.go('dividas');
      },
      async debtMode(d) { S.cur.prefs.debtMode = d.v; await X.save(S.cur); X.render(); },
      async debtExtra() { S.cur.prefs.debtExtra = M.parseBRL((document.getElementById('dextra') || {}).value); await X.save(S.cur); X.render(); },
      goResumo() { X.go('resumo'); },
      varSel(d) { S.varSel = d.v; X.render(); },
      goSubs() { S.subsReturn = S.view; X.go('assinaturas'); },
      subsBack() { X.go(['contas', 'home'].includes(S.subsReturn) ? S.subsReturn : 'home'); },
      newSub() {
        const pr = S.cur.prefs;
        S.u = { id: null, name: '', emo: '📺', cents: 0, cycle: 'mensal', day: new Date().getDate(), month: new Date().getMonth() + 1,
          pay: pr.lastPay || 'credito', wallet: null, trial: false, trialEnd: null, auto: true };
        if (S.u.pay === 'credito') { const cs = wallets('cartao'); if (cs.length === 1) S.u.wallet = cs[0].id; }
        S.u0 = snapU(S.u); X.go('subform');
      },
      editSub(d) { const u = S.recs.find((r) => r.id === d.id); if (!u) return; S.u = { ...u, trial: !!u.trialEnd }; S.u0 = snapU(S.u); X.go('subform'); },
      usug(d) { readU(); const sg = SUB_SUG.find((x) => x[0] === d.v); if (sg) { S.u.name = sg[0]; S.u.emo = sg[1]; } X.render(); },
      ucycle(d) { readU(); S.u.cycle = d.v; X.render(); },
      upay(d) { readU(); S.u.pay = d.v; S.u.wallet = null; if (d.v === 'credito') { const cs = wallets('cartao'); if (cs.length === 1) S.u.wallet = cs[0].id; } X.render(); },
      uwallet(d) { readU(); S.u.wallet = S.u.wallet === d.v ? null : d.v; X.render(); },
      utrial(d) { readU(); S.u.trial = d.v === '1'; if (!S.u.trial) S.u.trialEnd = null; X.render(); },
      uauto(d) { readU(); S.u.auto = d.v === '1'; X.render(); },
      async uBack() { readU(); if (!(await leave(snapU(S.u) !== S.u0, 'nesta assinatura'))) return; S.u = null; X.go('assinaturas'); },
      async usave() {
        readU();
        const u = S.u;
        if (!u.name.trim()) return X.toast('Dê um nome, tipo "Netflix".');
        if (!u.cents) return X.toast('Coloque o valor.');
        if (u.trial && !u.trialEnd) return X.toast('Coloque quando o teste grátis acaba.');
        let startDate = u.startDate || today();
        if (!u.id && !u.trial) {
          // Já cobrou neste mês (ou neste ano, se anual) antes de cadastrar? Pergunta se lança.
          const k = M.mkey(new Date());
          const isMonth = u.cycle !== 'anual' || Number(k.slice(5)) === Number(u.month);
          const dt = M.dayIn(k, u.day);
          if (isMonth && dt < M.parse(today())) {
            const yes = await X.modal({ title: `A cobrança de ${M.monthName(k)} (dia ${u.day}) já aconteceu?`,
              html: '<p>Se sim, eu lanço ela no extrato agora, pra o mês ficar certinho.</p>',
              buttons: [{ label: 'Não lançar', value: false }, { label: 'Sim, lançar', value: true, kind: 'primary' }] });
            if (yes) startDate = M.ymd(dt);
          }
        }
        const rec = { id: u.id || 's-' + Sec.uid(), type: 'sub', name: u.name.trim().slice(0, 30), emo: u.emo || '📺', cents: u.cents, cycle: u.cycle, day: u.day,
          month: u.cycle === 'anual' ? u.month : null, pay: u.pay, wallet: u.wallet || null, cat: 'assinaturas', ess: false,
          trialEnd: u.trial ? u.trialEnd : null, auto: u.auto !== false, active: true, startDate, createdAt: u.createdAt || new Date().toISOString() };
        await put(rec);
        await autoPostSubs();
        S.u = null; X.go('assinaturas');
        const td = trialDays(rec);
        X.toast(td !== null ? `Salvo. Aviso você antes do teste acabar (${M.shortDate(M.parse(rec.trialEnd))}).` : 'Assinatura salva.');
      },
      async udel() {
        const ok = await X.modal({ title: `Cancelou "${esc(S.u.name)}"?`, html: '<p>Ela sai da lista e para de ser lançada. As cobranças que já foram continuam no extrato.</p>',
          buttons: [X.CANCEL, { label: 'Cancelei', value: true, kind: 'danger' }] });
        if (!ok) return;
        const cur = S.recs.find((r) => r.id === S.u.id);
        if (cur) await put({ ...cur, active: false, endedAt: today() });
        S.u = null; X.go('assinaturas');
        X.toast(X.tone(S.cur) === 'debochado' ? 'Uma assinatura a menos. Seu bolso agradece.' : 'Pronto! Uma despesa a menos todo mês.');
      },
      goPlan() { X.go('orcamento'); },
      planEdit() {
        const key = M.mkey(S.month);
        const pr = planRec(key);
        S.peReturn = S.view;
        S.pe = { key, out: { ...((pr && pr.out) || {}) }, in: { ...((pr && pr.in) || {}) }, items: JSON.parse(JSON.stringify((pr && pr.items) || {})) };
        S.pe0 = JSON.stringify([S.pe.out, S.pe.in, S.pe.items]);
        X.go('planedit');
      },
      peBills() {
        readPE();
        const by = {};
        bills().filter((b) => b.payer !== 'outro').forEach((b) => { by[b.cat] = (by[b.cat] || 0) + myPart(b, b.kind === 'fixa' ? b.cents : billAvg(b, S.pe.key)); });
        Object.entries(by).forEach(([cat, v]) => { S.pe.out[cat] = Math.max(S.pe.out[cat] || 0, v); });
        X.render(); X.toast('Preenchi com o valor das contas fixas.');
      },
      peDetail(d) {
        readPE();
        const isIn = d.cat.startsWith('in:');
        const cur = isIn ? S.pe.in[d.cat.slice(3)] || 0 : S.pe.out[d.cat] || 0;
        // sugere itens a partir das contas fixas dessa categoria
        const fromBills = isIn ? [] : bills().filter((b) => b.cat === d.cat && b.payer !== 'outro').map((b) => ({ name: b.name, cents: myPart(b, b.kind === 'fixa' ? b.cents : billAvg(b, S.pe.key)) }));
        S.pe.items[d.cat] = fromBills.length ? fromBills : [{ name: '', cents: cur }];
        X.render();
      },
      peItemAdd(d) { readPE(); S.pe.items[d.cat].push({ name: '', cents: 0 }); X.render(); },
      peItemDel(d) {
        readPE(); const it = S.pe.items[d.cat]; it.splice(Number(d.i), 1);
        const isIn = d.cat.startsWith('in:'), cat = isIn ? d.cat.slice(3) : d.cat, tgt = isIn ? S.pe.in : S.pe.out;
        const sum = it.reduce((a, x) => a + (x.cents || 0), 0); if (sum) tgt[cat] = sum; else delete tgt[cat];
        if (!it.length) delete S.pe.items[d.cat]; X.render();
      },
      peUndetail(d) { readPE(); delete S.pe.items[d.cat]; X.render(); },
      pePrev() {
        readPE();
        const prev = budget(M.addMonths(S.pe.key, -1));
        prev.out.forEach((r) => { if (r.real && !S.pe.out[r.cat]) S.pe.out[r.cat] = r.real; });
        prev.inn.forEach((r) => { if (r.real && !S.pe.in[r.cat]) S.pe.in[r.cat] = r.real; });
        X.render(); X.toast('Copiei o real do mês passado nas categorias vazias.');
      },
      async peBack() {
        readPE();
        if (!(await leave(JSON.stringify([S.pe.out, S.pe.in, S.pe.items]) !== S.pe0, 'no planejamento'))) return;
        const r = S.peReturn; S.pe = null; X.go(r === 'orcamento' ? 'orcamento' : 'home');
      },
      async peSave() {
        readPE();
        const pe = S.pe;
        Object.keys(pe.items).forEach((c) => { pe.items[c] = pe.items[c].filter((it) => it.cents || (it.name || '').trim()); if (!pe.items[c].length) delete pe.items[c]; });
        await put({ id: `plan-${pe.key}`, type: 'plan', key: pe.key, out: pe.out, in: pe.in, items: pe.items, updatedAt: new Date().toISOString() });
        S.pe = null; X.go('orcamento');
        const t = X.tone(S.cur);
        X.toast(t === 'debochado' ? 'Planejamento salvo. Agora é cumprir, hein.' : 'Planejamento salvo! Vou te ajudar a acompanhar.');
      },
      openBill(d) {
        const b = S.recs.find((r) => r.id === d.id); if (!b) return;
        const pr = S.cur.prefs;
        S.bpReturn = S.view;
        S.bp = { bill: b.id, key: d.k || M.mkey(S.month), pay: pr.lastPay || null, wallet: pr.lastPay && pr.lastPay !== 'dinheiro' ? pr.lastWallet || null : null };
        const w = S.recs.find((r) => r.id === S.bp.wallet);
        if (w && ((S.bp.pay === 'credito') !== (w.kind === 'cartao'))) S.bp.wallet = null;
        if (b.cardPay && S.recs.find((r) => r.id === b.cardPay)) { S.bp.pay = 'credito'; S.bp.wallet = b.cardPay; }
        S.bpVal = null;
        X.go('billpay');
      },
      bpBack() { const r = S.bpReturn; S.bp = null; X.go(['home', 'contas'].includes(r) ? r : 'contas'); },
      bppay(d) {
        S.bp.pay = d.v; S.bp.wallet = null;
        if (d.v === 'credito') { const cs = wallets('cartao'); if (cs.length === 1) S.bp.wallet = cs[0].id; }
        keepBpVal(); X.render();
      },
      bpwallet(d) { S.bp.wallet = S.bp.wallet === d.v ? null : d.v; keepBpVal(); X.render(); },
      async bpvalue() {
        const v = M.parseBRL((document.getElementById('bpval') || {}).value);
        if (!v) return X.toast('Coloque o valor da conta.');
        const b = S.recs.find((r) => r.id === S.bp.bill);
        const cur = billPay(b, S.bp.key);
        await put({ ...(cur || { id: `bp-${b.id}-${S.bp.key}`, type: 'billpay', bill: b.id, key: S.bp.key, paidAt: null, txId: null }), cents: v });
        S.bpVal = null; X.render(); X.toast('Valor guardado. Quando pagar, toque em "Paguei".');
      },
      async bpayNoTx() {
        const b = S.recs.find((r) => r.id === S.bp.bill); if (!b) return;
        const v = M.parseBRL((document.getElementById('bpval') || {}).value) || b.cents;
        const cur = billPay(b, S.bp.key);
        await put({ ...(cur || { id: `bp-${b.id}-${S.bp.key}`, type: 'billpay', bill: b.id, key: S.bp.key }), cents: v, paidAt: new Date().toISOString(), txId: null, noTx: true });
        const ret = S.bpReturn; S.bp = null; S.bpVal = null;
        X.go(ret === 'home' ? 'home' : 'contas'); X.toast(`${b.name} marcada como paga, sem lançar gasto de novo.`);
      },
      async bpay() {
        const b = S.recs.find((r) => r.id === S.bp.bill); if (!b) return;
        const v = M.parseBRL((document.getElementById('bpval') || {}).value);
        if (!v) return X.toast('Coloque o valor da conta.');
        if (!S.bp.pay) return;
        const mine = myPart(b, v);
        const tx = { id: Sec.uid(), type: 'tx', dir: 'out', cents: mine, cat: b.cat || 'casa', pay: S.bp.pay, wallet: S.bp.wallet || null, ess: b.ess !== false,
          parcelas: 1, desc: b.name + (b.payer === 'dividido' ? ` (sua parte ${b.share || 50}%)` : ''), date: today(), billId: b.id, billKey: S.bp.key, createdAt: new Date().toISOString(), updatedAt: new Date().toISOString() };
        { const ref = billPlanRef(b, tx.date.slice(0, 7)); if (ref) { tx.cat = ref.cat; tx.item = ref.item; } }
        await put(tx);
        const cur = billPay(b, S.bp.key);
        await put({ ...(cur || { id: `bp-${b.id}-${S.bp.key}`, type: 'billpay', bill: b.id, key: S.bp.key }), cents: v, paidAt: new Date().toISOString(), txId: tx.id });
        S.cur.prefs.lastPay = tx.pay; S.cur.prefs.lastWallet = tx.wallet; await X.save(S.cur);
        S.bpVal = null;
        const t = X.tone(S.cur);
        const left = dueList(M.mkey(new Date())).filter((d) => !d.paid);
        const ret = S.bpReturn; S.bp = null;
        if (ret === 'home') {
          S.mood = 'feliz';
          S.fala = fill(X.catFala(t, left.length ? 'contaPaga' : 'tudoPago'), { conta: b.name });
          X.go('home');
        } else { X.go('contas'); X.toast(fill(X.catFala(t, left.length ? 'contaPaga' : 'tudoPago'), { conta: b.name })); }
        X.celebrate();
      },
      async bpayOther() {
        const b = S.recs.find((r) => r.id === S.bp.bill); if (!b) return;
        const v = M.parseBRL((document.getElementById('bpval') || {}).value) || billInst(b, S.bp.key).cents;
        const cur = billPay(b, S.bp.key);
        await put({ ...(cur || { id: `bp-${b.id}-${S.bp.key}`, type: 'billpay', bill: b.id, key: S.bp.key }), cents: v, paidAt: new Date().toISOString(), txId: null, byOther: true });
        X.render(); X.celebrate(); X.toast(`Anotado: ${b.payerName || 'ela'} pagou ${b.name}.`);
      },
      async icsFor(d) { await exportIcs(d.v); },
      async bunpay() {
        const b = S.recs.find((r) => r.id === S.bp.bill); const cur = b && billPay(b, S.bp.key);
        if (!cur) return;
        const ok = await X.modal({ title: 'Desmarcar pagamento?', html: '<p>O gasto que foi lançado junto também sai do extrato.</p>', buttons: [X.CANCEL, { label: 'Desmarcar', value: true, kind: 'danger' }] });
        if (!ok) return;
        if (cur.txId) await del(cur.txId);
        await put({ ...cur, paidAt: null, txId: null });
        X.render();
      },
      newBill() {
        S.b = { id: null, name: '', emo: '🧾', kind: 'fixa', cents: 0, dueDay: 10, cat: 'casa', ess: true };
        S.b0 = snapB(S.b); S.bReturn = S.view; X.go('billform');
      },
      editBill(d) {
        const b = S.recs.find((r) => r.id === d.id); if (!b) return;
        S.b = { ...b }; S.b0 = snapB(S.b); S.bReturn = S.view; X.go('billform');
      },
      bsug(d) {
        readB();
        const sg = BILL_SUG.find((x) => x[0] === d.v); if (!sg) return;
        S.b.name = sg[0]; S.b.emo = sg[1]; S.b.kind = sg[2];
        X.render();
      },
      bkind(d) { readB(); S.b.kind = d.v; X.render(); },
      bess(d) { readB(); S.b.ess = d.v === '1'; X.render(); },
      bpayer(d) { readB(); S.b.payer = d.v; if (d.v !== 'eu' && !S.b.payerName) S.b.payerName = 'Mãe'; X.render(); },
      async bBack() {
        readB();
        if (!(await leave(snapB(S.b) !== S.b0, 'nesta conta'))) return;
        const r = S.bReturn; S.b = null; X.go(r === 'billpay' && S.bp ? 'billpay' : 'contas');
      },
      async bsave() {
        readB();
        const b = S.b;
        if (!b.name.trim()) return X.toast('Dê um nome, tipo "Aluguel".');
        if (!b.cents) return X.toast(b.kind === 'fixa' ? 'Coloque o valor.' : 'Coloque uma estimativa do valor.');
        let startKey = b.startKey;
        if (!b.id) {
          // Conta nova cujo vencimento deste mês já passou: pergunta se já foi paga (pra não aparecer "atrasada" à toa)
          const nowKey = M.mkey(new Date());
          startKey = nowKey;
          if (M.dayIn(nowKey, b.dueDay) < M.parse(today())) {
            const paidAlready = await X.modal({ title: `A de ${M.monthName(nowKey)} já foi paga?`,
              html: `<p>Ela venceu dia ${b.dueDay}. Se já pagou, ela começa a aparecer a partir de ${M.monthName(M.addMonths(nowKey, 1))}.</p>`,
              buttons: [{ label: 'Ainda não', value: false }, { label: 'Já paguei', value: true, kind: 'primary' }] });
            if (paidAlready) startKey = M.addMonths(nowKey, 1);
          }
        }
        const rec = { id: b.id || 'b-' + Sec.uid(), type: 'bill', name: b.name.trim().slice(0, 30), emo: b.emo || '🧾', kind: b.kind, cents: b.cents, cardPay: b.cardPay || null, cardFee: b.cardFee || 0, planCat: b.planCat || null, planItem: b.planItem || null,
          dueDay: b.dueDay, cat: b.cat || 'casa', ess: !!b.ess, startKey, archived: false, createdAt: b.createdAt || new Date().toISOString(),
          payer: b.payer || 'eu', payerName: b.payer && b.payer !== 'eu' ? (b.payerName || '').trim().slice(0, 20) || 'Outra pessoa' : '', share: b.payer === 'dividido' ? (b.share || 50) : null };
        await put(rec);
        await fixBillTx(rec.id, true);
        const r = S.bReturn; S.b = null;
        X.go(r === 'billpay' && S.bp ? 'billpay' : 'contas');
        X.toast('Conta fixa salva. Ela aparece todo mês.');
      },
      async bdel() {
        const n = S.recs.filter((r) => r.type === 'billpay' && r.bill === S.b.id && r.paidAt).length;
        const ok = await X.modal({ title: `Apagar "${esc(S.b.name)}"?`,
          html: `<p>Ela para de aparecer nos próximos meses.${n ? ' Os pagamentos antigos continuam no extrato.' : ''}</p>`,
          buttons: [X.CANCEL, { label: 'Apagar', value: true, kind: 'danger' }] });
        if (!ok) return;
        const cur = S.recs.find((r) => r.id === S.b.id);
        if (n && cur) await put({ ...cur, archived: true }); else await del(S.b.id);
        S.b = null; S.bp = null; X.go('contas');
      },
      async ics() { await exportIcs(); },
      openFatura(d) { S.wd = d.id; S.fk = d.k; S.wdReturn = S.view; X.go('wdetail'); },
      payGo(d) { S.xpay = d.v; S.xfilter = 'out'; X.go('extrato'); },
      fk(d) { S.fk = M.addMonths(S.fk, Number(d.d)); X.render(); },
      async fpEdit() {
        const w = S.recs.find((r) => r.id === S.wd); if (!w) return; const p = paidRec(w, S.fk); if (!p) return;
        const pk = M.mkey(new Date(p.paidAt)), prev = M.addMonths(pk, -1), next = M.addMonths(pk, 1);
        const mn = (k) => M.monthName(k).toLowerCase();
        const r = await X.modal({ title: 'Corrigir pagamento da fatura', html: `<p>Quanto saiu da conta? Hoje está contando em <b>${mn(pk)}</b> (pago ${new Date(p.paidAt).toLocaleDateString('pt-BR')}).</p><p class="tiny">Se você pagou com o dinheiro do mês seguinte (ex.: pagou dia 30 com o que entrou dia 1º), mova pro mês em que o dinheiro entrou, pra conta do mês bater.</p>`,
          input: p.cents ? (p.cents / 100).toFixed(2).replace('.', ',') : 'Ex.: 2.873,31',
          buttons: [X.CANCEL, { label: `Contar em ${mn(prev)}`, value: 'prev' }, { label: `Contar em ${mn(next)}`, value: 'next' }, { label: 'Salvar', value: 'keep', kind: 'primary' }] });
        if (!r || !r.value) return; const c = M.parseBRL(r.text || '') || p.cents; if (!c) return X.toast('Coloque o valor.');
        let paidAt = p.paidAt;
        if (r.value === 'next') paidAt = new Date(Number(next.slice(0, 4)), Number(next.slice(5)) - 1, 1, 12).toISOString();
        if (r.value === 'prev') paidAt = new Date(Number(pk.slice(0, 4)), Number(pk.slice(5)) - 1, 0, 12).toISOString();
        await put({ ...p, cents: c, paidAt }); X.render(); X.toast(r.value === 'keep' ? 'Valor corrigido.' : `Agora conta em ${mn(M.mkey(new Date(paidAt)))}.`);
      },
      async fpaid() {
        const w = S.recs.find((r) => r.id === S.wd); if (!w) return;
        const key = S.fk, p = paidRec(w, key);
        if (p) { await del(p.id); X.render(); X.toast('Pagamento desmarcado.'); return; }
        const ov = S.recs.find((x) => x.type === 'fatval' && x.wallet === w.id && x.key === key);
        const sug = ov ? ov.cents : M.sum(faturaItems(w, key));
        const r = await X.modal({ title: `Pagou a fatura do ${esc(w.name)}?`, html: `<p>Quanto saiu da sua conta? ${sug ? `O app calculou <b>${brl(sug)}</b> pelo que foi lançado.` : 'Nada foi lançado nesse cartão, então coloque o valor que você pagou.'}</p><p class="tiny">Entra em "Saiu da conta" hoje. As compras do cartão continuam nos gastos do mês em que foram feitas.</p>`,
          input: sug ? (sug / 100).toFixed(2).replace('.', ',') : 'Ex.: 2.873,31', buttons: [X.CANCEL, { label: 'Paguei', value: true, kind: 'primary' }] });
        if (!r || !r.value) return;
        const total = M.parseBRL(r.text || '') || sug;
        if (!total) return X.toast('Coloque o valor que você pagou.');
        await put({ id: `fp-${w.id}-${key}`, type: 'fatpaid', wallet: w.id, key, cents: total, paidAt: new Date().toISOString() });
        X.render(); X.celebrate();
        X.toast(fill(X.catFala(X.tone(S.cur), 'contaPaga'), { conta: `Fatura do ${w.name}` }));
      },
      newPrev(d) {
        const w = S.recs.find((r) => r.id === d.id); if (!w) return;
        S.cp = { id: null, kind: 'cardopen', wallet: w.id, cents: 0, desc: '', next: null, total: null, ess: null, key: openKey(w) };
        S.cp0 = null; X.go('cardprev');
      },
      editPrev(d) {
        const r = S.recs.find((x) => x.id === d.id); if (!r) return;
        S.cp = { id: r.id, kind: r.type, wallet: r.wallet, cents: r.type === 'cardinst' ? r.parcela : r.cents, desc: r.desc || '',
          next: r.next, total: r.total, ess: r.ess ?? null, key: r.type === 'cardinst' ? r.firstKey : r.key, createdAt: r.createdAt };
        readCP(); S.cp0 = JSON.stringify(S.cp); X.go('cardprev');
      },
      cpkind(d) { readCP(); S.cp.kind = d.v; X.render(); },
      cpkey(d) { readCP(); S.cp.key = d.v; X.render(); },
      cpess(d) { readCP(); S.cp.ess = d.v === '' ? null : d.v === '1'; X.render(); },
      async cpBack() {
        readCP();
        const dirty = S.cp0 ? JSON.stringify(S.cp) !== S.cp0 : !!(S.cp.cents || S.cp.desc);
        if (!(await leave(dirty, 'aqui'))) return;
        S.cp = null; X.go('wdetail');
      },
      async cpsave() {
        readCP();
        const c = S.cp;
        if (!c.cents) return X.toast('Coloque o valor.');
        let rec;
        if (c.kind === 'cardopen') {
          rec = { id: c.id || Sec.uid(), type: 'cardopen', wallet: c.wallet, key: c.key, cents: c.cents, desc: 'Valor que já estava na fatura', ess: c.ess };
        } else {
          if (!c.desc.trim()) return X.toast('Diga o que é, tipo "Geladeira".');
          if (!c.next || !c.total || c.next > c.total) return X.toast('Confira as parcelas: ex. parcela 4 de 10.');
          rec = { id: c.id || Sec.uid(), type: 'cardinst', wallet: c.wallet, desc: c.desc.trim().slice(0, 40), parcela: c.cents,
            next: c.next, total: c.total, remaining: c.total - c.next + 1, firstKey: c.key, ess: c.ess };
        }
        rec.createdAt = c.createdAt || new Date().toISOString();
        await put(rec);
        S.cp = null; S.fk = rec.key || rec.firstKey; X.go('wdetail');
        X.toast(rec.type === 'cardinst' ? `Parcelamento salvo: ${rec.remaining} parcela(s) pela frente.` : 'Valor salvo na fatura.');
      },
      async cpdel() {
        const ok = await X.modal({ title: 'Apagar?', html: '<p>Ele sai das faturas.</p>', buttons: [X.CANCEL, { label: 'Apagar', value: true, kind: 'danger' }] });
        if (!ok) return;
        await del(S.cp.id); S.cp = null; X.go('wdetail');
      },
      wdBack() { X.go(['home', 'contas'].includes(S.wdReturn) ? S.wdReturn : 'carteira'); },

      newCat(d) {
        if (S.view === 'lancar') readF();
        S.cReturn = d.ret || 'settings';
        S.c = { id: null, dir: S.view === 'lancar' && S.f ? S.f.dir : 'out', name: '', emo: '🏷️', ess: false };
        S.c0 = JSON.stringify([S.c.dir, '', S.c.emo, S.c.ess]);
        X.go('catform');
      },
      editCat(d) {
        const r = S.recs.find((x) => x.id === d.id); if (!r) return;
        S.cReturn = 'settings'; S.c = { ...r, ess: !!r.ess };
        S.c0 = JSON.stringify([S.c.dir, S.c.name.trim(), S.c.emo, S.c.ess]);
        X.go('catform');
      },
      cdir(d) { readC(); S.c.dir = d.v; X.render(); },
      cemo(d) { readC(); S.c.emo = d.v; const e = document.getElementById('cemoji'); if (e) e.value = ''; X.render(); },
      cess(d) { readC(); S.c.ess = d.v === '1'; X.render(); },
      async cBack() {
        if (!(await leave(cDirty(), 'nesta categoria'))) return;
        S.c = null; X.go(S.cReturn === 'lancar' && S.f ? 'lancar' : 'settings');
      },
      async csave() {
        readC();
        const c = S.c;
        if (!c.name.trim()) return X.toast('Dê um nome pra categoria.');
        const dup = M.cats(c.dir).find((x) => x.id !== c.id && x.nome.toLowerCase() === c.name.trim().toLowerCase());
        if (dup) return X.toast(`Já existe a categoria "${dup.nome}".`);
        const rec = { id: c.id || 'c-' + Sec.uid(), type: 'cat', dir: c.dir, name: c.name.trim().slice(0, 24), emo: c.emo || '🏷️',
          ess: c.dir === 'out' ? !!c.ess : null, archived: false, createdAt: c.createdAt || new Date().toISOString() };
        await put(rec);
        S.c = null;
        if (S.cReturn === 'lancar' && S.f) { S.f.cat = rec.id; S.f.ess = null; X.go('lancar'); }
        else X.go('settings');
        X.toast('Categoria salva.');
      },
      async cdel() {
        const n = txs().filter((r) => r.cat === S.c.id).length;
        const ok = await X.modal({ title: `Apagar "${esc(S.c.name)}"?`,
          html: n ? `<p>${n} lançamento(s) usam essa categoria. Eles continuam no extrato com o mesmo nome, ela só some da lista de escolha.</p>` : '<p>Ela some da lista de escolha.</p>',
          buttons: [X.CANCEL, { label: 'Apagar', value: true, kind: 'danger' }] });
        if (!ok) return;
        const r = S.recs.find((x) => x.id === S.c.id);
        if (n && r) await put({ ...r, archived: true }); else await del(S.c.id);
        S.c = null; X.go('settings');
      },

      newWallet(d) {
        if (S.view === 'lancar') readF();
        S.wReturn = d.ret || 'carteira';
        S.w = { id: null, kind: d.kind || 'conta', name: '', closeDay: 1, dueDay: 10 };
        S.w0 = JSON.stringify([S.w.kind, '', 1, 10]);
        X.go('wallet');
      },
      editWallet(d) {
        const w = S.recs.find((r) => r.id === d.id); if (!w) return;
        S.wReturn = S.view === 'wdetail' ? 'wdetail' : 'carteira'; S.w = { ...w };
        S.w0 = JSON.stringify([w.kind, w.name.trim(), w.closeDay, w.dueDay]);
        X.go('wallet');
      },
      wkind(d) { readW(); S.w.kind = d.v; S.w0 = JSON.stringify([d.v, '', 1, 10]); X.render(); },
      wsug(d) {
        const n = document.getElementById('wname');
        const v = (S.w.kind === 'cartao' ? 'Cartão ' : 'Conta ') + d.v;
        if (n) { n.value = v; n.focus(); }
        S.w.name = v;
      },
      async wBack() {
        if (!(await leave(wDirty(), S.w && S.w.kind === 'cartao' ? 'neste cartão' : 'nesta conta'))) return;
        const ret = S.wReturn; S.w = null;
        X.go(ret === 'lancar' && S.f ? 'lancar' : ret === 'wdetail' ? 'wdetail' : 'carteira');
      },
      async wsave() {
        readW();
        const w = S.w;
        if (!w.name.trim()) return X.toast('Dê um nome, tipo "Conta Nubank".');
        const rec = { id: w.id || Sec.uid(), type: 'wallet', kind: w.kind, name: w.name.trim().slice(0, 30),
          closeDay: w.kind === 'cartao' ? w.closeDay : null, dueDay: w.kind === 'cartao' ? w.dueDay : null,
          createdAt: w.createdAt || new Date().toISOString() };
        if (w.kind === 'cartao') {
          const old = w.id ? S.recs.find((x) => x.id === w.id) : null;
          rec.limit = w.limit || null; rec.limitHist = (old && old.limitHist) || [];
          if (rec.limit && (!old || old.limit !== rec.limit)) rec.limitHist = [...rec.limitHist, { date: today(), cents: rec.limit }];
          if (old && old.limit && rec.limit > old.limit) setTimeout(() => X.toast(`🎉 Limite subiu ${brl(rec.limit - old.limit)}!`), 900);
        }
        await put(rec);
        S.w = null;
        if (S.wReturn === 'lancar' && S.f) {
          S.f.wallet = rec.id;
          if (rec.kind === 'cartao') S.f.pay = 'credito';
          else if (S.f.dir === 'out' && S.f.pay !== 'pix' && S.f.pay !== 'debito') S.f.pay = 'pix';
          X.go('lancar');
        } else if (S.wReturn === 'wdetail') X.go('wdetail');
        else X.go('carteira');
        X.toast(rec.kind === 'cartao' ? 'Cartão salvo.' : 'Conta salva.');
      },
      async wdel() {
        const n = txs().filter((r) => r.wallet === S.w.id).length;
        const ok = await X.modal({ title: `Apagar "${esc(S.w.name)}"?`,
          html: n ? `<p>${n} lançamento(s) usam esse nome. Eles <b>continuam</b> no extrato, só ficam sem essa etiqueta.</p>` : '<p>Pode apagar tranquila.</p>',
          buttons: [X.CANCEL, { label: 'Apagar', value: true, kind: 'danger' }] });
        if (!ok) return;
        for (const r of txs().filter((x) => x.wallet === S.w.id)) { r.wallet = null; await put(r); }
        for (const r of S.recs.filter((x) => ['cardopen', 'cardinst', 'fatpaid'].includes(x.type) && x.wallet === S.w.id)) await del(r.id);
        await del(S.w.id);
        S.w = null; S.wd = null;
        X.go('carteira');
      }
    };

    // Botão "voltar" do Android nas telas deste módulo. true = tratado aqui.
    function back() {
      const map = { lancar: 'lancBack', wallet: 'wBack', catform: 'cBack', wdetail: 'wdBack', cardprev: 'cpBack', billform: 'bBack', billpay: 'bpBack', planedit: 'peBack',
        subform: 'uBack', assinaturas: 'subsBack', divida: 'dvBack', debtform: 'dBack', relatorio: 'repBack',
        caixinhas: 'cxBack', caixa: 'gBack', caixaform: 'gfBack', vontades: 'vtBack', investir: 'invBack', rotina: 'rotBack', rotform: 'rotFBack', caixa2: 'cx2Back', incform: 'incBack' };
      if (S.view === 'dividas') { X.go('home'); return true; }
      if (S.view === 'contas' || S.view === 'orcamento') { X.go('home'); return true; }
      if (S.view === 'resumo') { X.go('extrato'); return true; }
      if (map[S.view]) { Promise.resolve(actions[map[S.view]]()).catch(() => {}); return true; }
      return false;
    }

    return {
      reload, home, moodOnEnter, back, settingsCats, state,
      views: { lancar: vLancar, extrato: vExtrato, carteira: vCarteira, wallet: vWallet, wdetail: vWDetail, catform: vCatForm, cardprev: vPrev,
        contas: vContas, billform: vBillForm, billpay: vBillPay, orcamento: vOrcamento, planedit: vPlanEdit,
        resumo: vResumo, assinaturas: vSubs, subform: vSubForm, dividas: vDividas, divida: vDivida, debtform: vDebtForm, relatorio: vRelatorio, mais: vMais, caixinhas: vCaixinhas, caixa: vCaixa, caixaform: vCaixaForm, vontades: vVontades, investir: vInvestir, rotina: vRotina, rotform: vRotForm, caixa2: vCaixa2, incform: vIncForm },
      actions,
      onInput(e) { if (e.target.id === 'fdesc' && S.f) S.f.desc = e.target.value; if (e.target.id === 'busca') filterMais(e.target.value); },
      onChange(e) { if (e.target.id === 'fdate' && S.f && e.target.value) { readF(); S.f.date = e.target.value; X.render(); } }
    };
  };
})();
