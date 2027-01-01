// Weighted sampling without replacement. The newest option is strictly chronological.
export function sampleWords(words, count, order, boostedIds = [], random = Math.random) {
  const unique = Array.from(new Map(words.map(w => [w.id, w])).values());
  if (order === 'newest') {
    const stamp = w => Date.parse(String(w.createdAt || '').replaceAll('/', '-')) || (Number(w.id) > 1e11 ? Number(w.id) : 0);
    return unique.map(w => ({w, t: stamp(w)}))
      .sort((a,b) => b.t-a.t || Number(b.w.id)-Number(a.w.id))
      .slice(0,count).map(entry => entry.w);
  }
  const boosted = new Set(boostedIds);
  return unique.map(w => {
    const weight = Math.max(1, Number(w.frequencyWeight) || 1) * (boosted.has(w.id) ? 3 : 1);
    return {w, rank: -Math.log(1-random()) / weight};
  }).sort((a,b) => a.rank-b.rank).slice(0,count).map(entry => entry.w);
}

export function toggleRows(rows, ids) {
  const all = ids.every(id => rows.includes(id));
  const next = new Set(rows);
  for (const id of ids) all ? next.delete(id) : next.add(id);
  return [...next];
}

export const modeNames = {quiz:'單字拼寫',kana:'五十音手寫',kanaReading:'五十音讀音',wordReading:'單詞讀音',
  hiraganaChart:'平假名總表',katakanaChart:'片假名總表',yoon:'拗音練習',similarKana:'相似字形',essay:'文章撰寫',reading:'文章閱讀',aiask:'AI 詢問'};

export function openWeakReading(DB, Router, script) {
  DB.saveKanaReadingPreferences({questionMode:'weak', script, rows:['all']});
  Router.navigate('kanaReadingPractice');
}

// The glyph and romanization come from the static kana curriculum, never a backup field.
export function mountKanaReport(container, {items, progress, writing, state, detail, startWeak}) {
  const root = container.querySelector('.report-kana');
  const score = row => writing ? row.bestScore : row.accuracy;
  const categories = [['all','全部'],['weak', writing ? '未滿 90 分' : '弱項'],['new','未練習']];
  const tabs = [['hiragana','平假名'],['katakana','片假名']];
  const allRows = items.map(item => ({item, record:progress.get(item.id)}));
  const filter = (row, key) => key === 'all' || (key === 'weak' ? row.record && score(row.record)<90 : !row.record);
  function draw() {
    const rows = allRows.filter(r=>r.item.script===state.script);
    const visible = rows.filter(row => filter(row,state.filter));
    const weak = rows.filter(row=>filter(row,'weak'));
    const eligible = weak.filter(row=>row.item.character!=='ッ');
    const chips = (values, key) => values.map(([id,label]) =>
      `<button type="button" data-report-${key}="${id}" aria-pressed="${state[key]===id}">${label}${key==='filter'?' '+rows.filter(r=>filter(r,id)).length:''}</button>`).join('');
    const grid = visible.map(({item,record})=>{
      const value = record ? score(record) : null;
      const tone = !record ? 'unseen' : value < 90 ? 'stats-below-target' : value===100 ? 'perfect' : 'on-target';
      const label = record ? String(value)+(writing?'':'%') : '—';
      const column = state.filter==='all' ? ({'や':1,'ゆ':3,'よ':5,'わ':1,'を':5,'ん':1,'ヤ':1,'ユ':3,'ヨ':5,'ワ':1,'ヲ':5,'ン':1,'ッ':1}[item.character] || (['が','ガ'].includes(item.character)?1:0)) : 0;
      return `<button class="kana-stat-item ${tone}" type="button" data-kana-detail="${item.id}" ${column?'style="grid-column:'+column+'"':''} aria-label="${item.character} ${item.romaji} ${record ? label : '尚未練習'}，查看詳情"><b lang="ja">${item.character}</b><span>${item.romaji}</span><strong>${label}</strong></button>`;
    }).join('');
    root.innerHTML = `<div class="report-controls" role="group" aria-label="假名類型">${chips(tabs,'script')}</div>
      <div class="report-controls filters" role="group" aria-label="成績篩選">${chips(categories,'filter')}</div>
      <p class="report-help">${writing?'顯示最高分，未滿 90 分以淡紅底標示。':'正確率低於 90% 以淡紅底標示。'}點選假名查看紀錄。</p>
      ${!writing && eligible.length ? `<button class="btn-primary report-weak" type="button" data-weak-report>練習這組弱項 · ${eligible.length} 字</button>` : ''}
      ${!writing && weak.length!==eligible.length?'<p class="report-help">小促音「ッ」請至相似字形練習。</p>':''}
      <div class="kana-stat-grid">${grid}</div>
      ${!visible.length ? '<p class="report-empty" role="status">'+(state.filter==='weak'?'這組已練過的假名都達標，或尚無紀錄。':'這組假名都已練過。')+'</p>':''}`;
  }
  root.onclick = event => {
    const btn = event.target.closest('button');
    if (!btn) return;
    const {reportScript,reportFilter,kanaDetail} = btn.dataset;
    if (reportScript || reportFilter) {
      if (reportScript) state.script=reportScript;
      if (reportFilter) state.filter=reportFilter;
      draw();
      root.querySelector(reportScript ? '[data-report-script][aria-pressed=true]' : '[data-report-filter][aria-pressed=true]')?.focus({preventScroll:true});
    } else if (kanaDetail) {
      const row=allRows.find(r=>r.item.id===kanaDetail);
      if (row) detail(row.item,row.record);
    } else if (btn.hasAttribute('data-weak-report')) startWeak(state.script);
  };
  draw();
}

export function organizeWordActions(container, editing) {
  const bar = container.querySelector('.db-toolbar');
  if (!bar || editing) return;
  const menu = document.createElement('details');
  menu.className='word-actions-menu';
  menu.innerHTML='<summary>更多操作 <span aria-hidden="true">⌄</span></summary><div></div>';
  for (const button of bar.querySelectorAll('button:not(#add-word-btn)')) menu.lastElementChild.append(button);
  menu.addEventListener('click', event => { if(event.target.closest('button')) menu.open=false; });
  menu.addEventListener('keydown', event => { if(event.key==='Escape'){menu.open=false;menu.firstElementChild.focus();} });
  bar.append(menu);
}

export function foldDriveConfig(cloud, configured) {
  const card=cloud.querySelector('#gd-client-id-input')?.closest('.settings-card');
  if(!card) return;
  const label=card.previousElementSibling;
  const panel=document.createElement('details');
  panel.className='drive-advanced';
  panel.open=!configured;
  panel.innerHTML='<summary>Google Drive 連線設定</summary>';
  if(label?.matches('.settings-section-label')) label.remove();
  card.before(panel);
  panel.append(card);
}
