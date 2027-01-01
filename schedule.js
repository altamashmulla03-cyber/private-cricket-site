(() => {
  'use strict';

  const ROUND_1_SLOTS = [
    ['8:30–9:00 AM', 1, 'T1 vs T2', 'T1', 2, 'T3 vs T4', 'T3'],
    ['9:01–9:31 AM', 3, 'T5 vs T6', 'T5', 4, 'T7 vs T8', 'T7'],
    ['9:32–10:02 AM', 5, 'T9 vs T10', 'T9', 6, 'T11 vs T12', 'T11'],
    ['10:03–10:33 AM', 7, 'T13 vs T14', 'T13', 8, 'T15 vs T16', 'T15'],
    ['10:34–11:04 AM', 9, 'T17 vs T18', 'T17', 10, 'T19 vs T20', 'T19'],
    ['11:05–11:35 AM', 11, 'T21 vs T22', 'T21', null, '', ''],
  ];

  const ROUND_2_SLOTS = [
    ['12:35–1:05 PM', 12, 13],
    ['1:06–1:36 PM', 14, 15],
    ['1:37–2:07 PM', 16, 17],
    ['2:08–2:38 PM', 18, 19],
    ['2:39–3:09 PM', 20, 21],
    ['3:10–3:40 PM', 22, null],
  ];

  const KNOCKOUT_MATCHES = [
    { id: 'p1', label: 'Preliminary 1 · 3:41–4:11 PM · Turf 1 · Rank 5 vs Rank 12', title: 'Preliminary 1 · Turf 1 (3:41–4:11 PM): Rank 5 vs Rank 12', defaultTeam: 'Rank 5' },
    { id: 'p2', label: 'Preliminary 2 · 3:41–4:11 PM · Turf 2 · Rank 6 vs Rank 11', title: 'Preliminary 2 · Turf 2 (3:41–4:11 PM): Rank 6 vs Rank 11', defaultTeam: 'Rank 6' },
    { id: 'p3', label: 'Preliminary 3 · 4:12–4:42 PM · Turf 1 · Rank 7 vs Rank 10', title: 'Preliminary 3 · Turf 1 (4:12–4:42 PM): Rank 7 vs Rank 10', defaultTeam: 'Rank 7' },
    { id: 'p4', label: 'Preliminary 4 · 4:12–4:42 PM · Turf 2 · Rank 8 vs Rank 9', title: 'Preliminary 4 · Turf 2 (4:12–4:42 PM): Rank 8 vs Rank 9', defaultTeam: 'Rank 8' },
    { id: 'qf1', label: 'QF 1 · 4:43–5:13 PM · Turf 1 · Rank 1 vs Winner (8/9)', title: 'QF 1 · Turf 1 (4:43–5:13 PM): Rank 1 vs Winner (8/9)', defaultTeam: 'Rank 1' },
    { id: 'qf2', label: 'QF 2 · 4:43–5:13 PM · Turf 2 · Rank 4 vs Winner (5/12)', title: 'QF 2 · Turf 2 (4:43–5:13 PM): Rank 4 vs Winner (5/12)', defaultTeam: 'Rank 4' },
    { id: 'qf3', label: 'QF 3 · 5:14–5:44 PM · Turf 1 · Rank 2 vs Winner (7/10)', title: 'QF 3 · Turf 1 (5:14–5:44 PM): Rank 2 vs Winner (7/10)', defaultTeam: 'Rank 2' },
    { id: 'qf4', label: 'QF 4 · 5:14–5:44 PM · Turf 2 · Rank 3 vs Winner (6/11)', title: 'QF 4 · Turf 2 (5:14–5:44 PM): Rank 3 vs Winner (6/11)', defaultTeam: 'Rank 3' },
    { id: 'sf1', label: 'SF 1 · 5:45–6:15 PM · Turf 1 · Winner QF 1 vs Winner QF 2', title: 'SF 1 · Turf 1 (5:45–6:15 PM): Winner QF 1 vs Winner QF 2', defaultTeam: '' },
    { id: 'sf2', label: 'SF 2 · 5:45–6:15 PM · Turf 2 · Winner QF 3 vs Winner QF 4', title: 'SF 2 · Turf 2 (5:45–6:15 PM): Winner QF 3 vs Winner QF 4', defaultTeam: '' },
    { id: 'final', label: 'Grand Final · 6:16–6:46 PM · Turf 1 · Winner SF 1 vs Winner SF 2', title: 'Grand Final · Turf 1 (6:16–6:46 PM): Winner SF 1 vs Winner SF 2', defaultTeam: '' },
  ];

  function buildFixtureGroups() {
    const r1Items = [];
    for (const [time, m1, pair1, team1, m2, pair2, team2] of ROUND_1_SLOTS) {
      r1Items.push({
        id: `m${m1}`,
        label: `Match ${m1} · ${time} · Turf 1 · ${pair1}`,
        title: `Match ${m1} · Turf 1 (${time}): ${pair1}`,
        defaultTeam: team1,
      });
      if (m2) {
        r1Items.push({
          id: `m${m2}`,
          label: `Match ${m2} · ${time} · Turf 2 · ${pair2}`,
          title: `Match ${m2} · Turf 2 (${time}): ${pair2}`,
          defaultTeam: team2,
        });
      }
    }

    const r2Items = [];
    for (const [time, m1, m2] of ROUND_2_SLOTS) {
      r2Items.push({
        id: `m${m1}`,
        label: `Match ${m1} · ${time} · Turf 1 (Drawn after R1)`,
        title: `Match ${m1} · Turf 1 (${time})`,
        defaultTeam: '',
      });
      if (m2) {
        r2Items.push({
          id: `m${m2}`,
          label: `Match ${m2} · ${time} · Turf 2 (Drawn after R1)`,
          title: `Match ${m2} · Turf 2 (${time})`,
          defaultTeam: '',
        });
      }
    }

    return [
      { group: '1. Round 1 (8:30–11:35 AM)', items: r1Items },
      { group: '3. Round 2 (12:35–3:40 PM · Drawn after Round 1)', items: r2Items },
      { group: '5–8. Knockouts & Grand Final (3:41–6:46 PM)', items: KNOCKOUT_MATCHES },
    ];
  }

  function wireMatchSlotPreset(selectEl, titleInput, teamInput) {
    if (!selectEl || !titleInput) return;

    const groups = buildFixtureGroups();
    const byId = new Map();

    const defaultOpt = document.createElement('option');
    defaultOpt.value = '';
    defaultOpt.textContent = 'Custom / choose scheduled match slot…';
    selectEl.replaceChildren(defaultOpt);

    for (const section of groups) {
      const optGroup = document.createElement('optgroup');
      optGroup.label = section.group;
      for (const item of section.items) {
        const opt = document.createElement('option');
        opt.value = item.id;
        opt.textContent = item.label;
        optGroup.appendChild(opt);
        byId.set(item.id, item);
      }
      selectEl.appendChild(optGroup);
    }

    if (teamInput) {
      teamInput.addEventListener('input', () => {
        delete teamInput.dataset.fromPreset;
      });
    }

    selectEl.addEventListener('change', () => {
      const chosen = byId.get(selectEl.value);
      if (!chosen) return;

      titleInput.value = chosen.title;

      if (teamInput) {
        const canFillTeam =
          !teamInput.value.trim() || teamInput.dataset.fromPreset === 'true';
        if (canFillTeam) {
          if (chosen.defaultTeam) {
            teamInput.value = chosen.defaultTeam;
            teamInput.dataset.fromPreset = 'true';
          } else {
            teamInput.value = '';
            delete teamInput.dataset.fromPreset;
          }
        }
      }
    });
  }

  window.TOURNAMENT_SCHEDULE = Object.freeze({
    wireMatchSlotPreset,
  });
})();
