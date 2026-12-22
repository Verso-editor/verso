/* Verso - new pages from a template, and today's note. The same in the web app and the desktop app.
 *   Templates: a blank page, the built-in ones below, and your own: every page in a folder called
 *   "Templates" (any case). {{title}} and {{date}} are filled in.
 *   Today: opens the page named after today's date (2026-12-19) in the folder "Daily", or makes it
 *   (from Templates/Daily if you have one).
 *   VersoTemplates.pick()  VersoTemplates.today()   Buttons: #newTemplate, #todayBtn */
(() => {
  'use strict';
  const P = window.VersoApp, Picker = window.VersoPicker;
  if (!P || !Picker) return;

  const today = () => { const d = new Date(), z = n => String(n).padStart(2, '0'); return `${d.getFullYear()}-${z(d.getMonth() + 1)}-${z(d.getDate())}`; };
  const longDate = () => new Date().toLocaleDateString(undefined, { weekday: 'long', year: 'numeric', month: 'long', day: 'numeric' });
  const fill = (text, title) => text.replaceAll('{{date}}', longDate()).replaceAll('{{title}}', title);
  const BUILT_IN = [
    ['Meeting notes', 'title: {{title}}\nsubtitle: {{date}}\n\n# Who\n\n- \n\n# Agenda\n\n- \n\n# Notes\n\n\n\n# Actions\n\n[ ] \n'],
    ['Project plan', 'title: {{title}}\n\nnote: What this is and why it matters, in two sentences.\n\n# Goals\n\n- \n\n# Steps\n\n[ ] \n[ ] \n\n# Risks\n\n- \n\n# Done when\n\n- \n'],
    ['Weekly review', 'title: {{title}}\nsubtitle: Week of {{date}}\n\n# Went well\n\n- \n\n# Could be better\n\n- \n\n# Next week\n\n[ ] \n'],
    ['How-to', 'title: {{title}}\n\ntip: Who this is for and what they will have at the end.\n\n# Before you start\n\n- \n\n# Steps\n\nsteps:\n  step: First\n    \n  step: Then\n    \n\n# If it goes wrong\n\n- \n'],
    ['Server or service', 'title: {{title}}\ntags: servers\n\ntable: At a glance\n  What | Value\n  Address | \n  Runs on | \n  Login | (where the password is kept, never the password)\n\n# What it does\n\n\n\n# How to update it\n\nsteps:\n  step: Back up\n    \n  step: Update\n    \n  step: Check it works\n    \n\n# When it breaks\n\n- \n'],
    ['Reading notes', 'title: {{title}}\nsubtitle: by \n\nquote: The line worth remembering. | Author\n\n# The big idea\n\n\n\n# Notes\n\n- \n\n# What I will do with it\n\n[ ] \n'],
  ];
  const folderNamed = name => P.state.groups.find(g => g.toLowerCase() === name);

  async function fromTemplate(name, text, group = '') {
    const title = P.uniqueName(name);
    await P.newDoc(title, fill(text, title), group);
    const n = document.getElementById('docName');
    if (n) { n.focus(); n.select(); }
    P.toast('Type a name for the new note, then Enter', 3500);
  }
  async function pageText(name) {
    const r = await P.api('GET', '/api/docs/' + encodeURIComponent(name));
    if (!r.ok) throw new Error('could not read ' + name);
    return r.text();
  }

  function items(q) {
    const folder = folderNamed('templates');
    const mine = folder ? P.state.docs.filter(d => d.group === folder).map(d => ({ name: d.name, mine: true })) : [];
    const list = [{ name: 'Blank page', blank: true }, ...mine, ...BUILT_IN.map(([name, text]) => ({ name, text }))];
    const out = Picker.rank(q, list, t => t.name).map(({ x, at }) => ({
      label: x.name, at, detail: x.blank ? '' : x.mine ? 'your template' : 'built in',
      run: async () => {
        try {
          if (x.blank) return await fromTemplate('Untitled', 'title: {{title}}\n\n');
          if (x.mine) return await fromTemplate(`New ${x.name}`, await pageText(x.name));
          return await fromTemplate(x.name, x.text);
        } catch (e) { P.toast(e.message, 5000); }
      },
    }));
    if (!folder) out.push({ label: 'Make your own: put pages in a folder called “Templates”', detail: 'tip', run: () => P.toast('Make a folder called Templates and put pages in it. {{title}} and {{date}} get filled in.', 6000) });
    return out;
  }
  const pick = () => Picker.open({ title: 'New note from a template', placeholder: 'Pick a template', source: items });

  async function openToday() {
    const name = today();
    try {
      if (P.state.docs.some(d => d.name === name)) return await P.openDoc(name);
      let text = 'title: {{date}}\n\n';
      const folder = folderNamed('templates'), tpl = folder && P.state.docs.find(d => d.group === folder && d.name.toLowerCase() === 'daily');
      if (tpl) text = await pageText(tpl.name);
      await P.newDoc(name, fill(text, name), folderNamed('daily') || 'Daily');
      P.src.focus(); P.src.setSelectionRange(P.src.value.length, P.src.value.length);
    } catch (e) { P.toast(e.message, 5000); }
  }

  document.getElementById('newTemplate')?.addEventListener('click', pick);
  document.getElementById('todayBtn')?.addEventListener('click', openToday);
  window.VersoTemplates = { pick, today: openToday, BUILT_IN };
})();
