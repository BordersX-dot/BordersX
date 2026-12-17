// Settler: personalised relocation checklist. Three ways in:
//   - the homepage Settler card → profile form (nationality, destination, visa type, email)
//   - after an Explorer analysis — app.js calls Settler.setup() with the results
//   - straight from the homepage — the picker screen asks for country + 3 quick answers
// Content lives in settler-data.js.
(() => {
  const { AFFILIATES, PHASES, COUNTRIES } = window.BX_SETTLER_DATA;
  const PASSIVE_INCOME_TYPES = ["Retired", "Unemployed", "Investment / passive income"];
  const STORAGE_PREFIX = "bx-settler:";
  const PROGRESS_KEY = "bordersx_settler_progress";
  const BANNER_DISMISSED_KEY = "bordersx_banner_dismissed";
  const PROFILE_KEY = "bordersx_profile";
  const SAVE_HOOK_URL = "https://hooks.zapier.com/hooks/catch/29005760/41l1km7/";
  // Introduction and alert requests go to their own Zap, separate from signups and saved progress.
  const REQUEST_HOOK_URL = "https://hooks.zapier.com/hooks/catch/29005760/4r76iix/";
  const SAVE_CARD_MIN_DONE = 3;

  let ctx = null;
  let current = null; // { key, steps }
  let returnTo = "results"; // screen the checklist back-link goes to
  let planLabels = {}; // country key → "Plan B · <title>" for countries a plan named
  let basisText = "";

  const choicesEl = document.getElementById("settler-choices");
  const pickerForm = document.getElementById("settler-picker-form");
  const pickerSubmit = document.getElementById("btn-picker-submit");
  const backLink = document.getElementById("btn-settler-back");
  const phasesEl = document.getElementById("settler-phases");
  const moveDateInput = document.getElementById("settler-move-date");
  const saveCard = document.getElementById("save-card");
  const saveForm = document.getElementById("save-form");
  const saveStatus = document.getElementById("save-status");
  const resumeBanner = document.getElementById("resume-banner");

  // Done-state and move date are per-browser conveniences, so a blocked or
  // empty localStorage just means starting fresh.
  function loadSaved(key) {
    try {
      const saved = JSON.parse(localStorage.getItem(STORAGE_PREFIX + key));
      return { done: Array.isArray(saved?.done) ? saved.done : [], moveDate: saved?.moveDate || "" };
    } catch {
      return { done: [], moveDate: "" };
    }
  }

  function save(key, data) {
    try {
      localStorage.setItem(STORAGE_PREFIX + key, JSON.stringify(data));
    } catch {
      // storage unavailable — progress just won't survive a reload
    }
  }

  // The most recent checklist with progress, so the homepage can offer to resume it.
  // ctx and basis are kept so the resumed checklist shows the same steps.
  function saveProgress(completedItems) {
    try {
      localStorage.setItem(PROGRESS_KEY, JSON.stringify({
        country: current.key,
        visaType: COUNTRIES[current.key].tagline,
        completedItems,
        savedAt: new Date().toISOString(),
        ctx,
        basis: basisText,
      }));
    } catch {
      // storage unavailable — no resume banner
    }
  }

  function loadProgress() {
    try {
      const progress = JSON.parse(localStorage.getItem(PROGRESS_KEY));
      if (!COUNTRIES[progress?.country] || !progress.completedItems?.length) return null;
      return progress;
    } catch {
      return null;
    }
  }

  function bannerDismissed() {
    try {
      return sessionStorage.getItem(BANNER_DISMISSED_KEY) === "1";
    } catch {
      return false;
    }
  }

  function refreshResumeBanner() {
    const progress = loadProgress();
    resumeBanner.hidden = !progress || bannerDismissed();
    if (progress) {
      document.getElementById("resume-link").textContent =
        `Welcome back — continue your ${displayName(progress.country)} checklist →`;
    }
  }

  const displayName = (key) => COUNTRIES[key].name.replace(/^the /, "The ");

  const resolve = (value) => (typeof value === "function" ? value(ctx) : value);

  // The country a plan is about = the supported country named earliest in its
  // title (falling back to the summary), so "UAE Golden Visa + Malta…" → UAE.
  function detectCountry(plan) {
    for (const text of [plan.title, plan.summary]) {
      const lower = (text || "").toLowerCase();
      let best = null;
      for (const [key, country] of Object.entries(COUNTRIES)) {
        for (const word of country.keywords) {
          const i = lower.search(new RegExp(`\\b${word}\\b`));
          if (i !== -1 && (!best || i < best.index)) best = { key, index: i };
        }
      }
      if (best) return best.key;
    }
    return null;
  }

  function setup(result, profile) {
    ctx = {
      eu: profile.eu,
      british: profile.nationality === "British",
      american: profile.nationality === "American",
      family: profile.dependants !== "Just me",
      passive: PASSIVE_INCOME_TYPES.includes(profile.incomeType),
      entrepreneur: profile.incomeType === "Business owner / equity holder" || profile.incomeType === "Self-employed / freelance",
      stage: "prepare",
    };

    const options = [];
    planLabels = {};
    [["B", result.planB], ["C", result.planC], ["A", result.planA]].forEach(([letter, plan]) => {
      const key = detectCountry(plan);
      if (key && !options.some((o) => o.key === key)) {
        planLabels[key] = `Plan ${letter} · ${plan.title}`;
        options.push({ key, sub: planLabels[key] });
      }
    });
    // Settler is Portugal-only for now: offer just Portugal, labelled with the
    // plan that named it when one did.
    const portugal = options.find((o) => o.key === "portugal") || { key: "portugal", sub: COUNTRIES.portugal.tagline };
    options.length = 0;
    options.push(portugal);

    choicesEl.innerHTML = "";
    options.forEach((option) => {
      const card = document.createElement("button");
      card.type = "button";
      card.className = "settler-choice";
      card.dataset.key = option.key;
      const name = document.createElement("strong");
      name.textContent = displayName(option.key);
      const sub = document.createElement("span");
      sub.textContent = option.sub;
      card.append(name, sub);
      choicesEl.appendChild(card);
    });
  }

  function formatDeadline(days) {
    if (days < 0) {
      const before = -days;
      return before < 14 ? `${before} days before arrival` : `${Math.round(before / 7)} weeks before arrival`;
    }
    if (days === 0) return "On arrival";
    if (days <= 90) return `Within ${days} days of arrival`;
    return `Within ${Math.round(days / 30)} months of arrival`;
  }

  function deadlineDate(moveDate, days) {
    if (!moveDate) return null;
    const date = new Date(`${moveDate}T00:00:00`);
    if (Number.isNaN(date.getTime())) return null;
    date.setDate(date.getDate() + days);
    return date;
  }

  // What to show depends on where the person is: steps needed to get the visa
  // disappear once they have it, and pre-departure logistics once they are there.
  const STAGE_LABELS = {
    prepare: "Preparing your application",
    approved: "Visa approved",
    arrived: "Already in Portugal",
  };
  // Prepare = only what is needed to win the visa. Settle = everything after.
  // A country with no pre-visa steps flagged keeps the full list in Prepare.
  let countryHasPre = false;
  function stageAllows(step) {
    const stage = ctx?.stage || "prepare";
    if (stage === "prepare") return countryHasPre ? !!step.pre : true;
    if (stage === "approved") return !step.pre || !!step.keep;
    if (stage === "arrived") return (!step.pre || !!step.keep) && !step.trip;
    return true;
  }

  // Prepare and Settle are two different pages: own wording, own phases.
  const MODE_COPY = {
    prepare: {
      eyebrow: "Prepare",
      title: "Get your application ready",
      lede: "Answer a few questions and we'll build your application checklist: NIF, bank account, insurance, apostilles and a lease, in the right order.",
      button: "Open my application checklist →",
      checklistEyebrow: "Prepare · Application checklist",
      checklistTitle: (c) => `Your ${c} visa application`,
    },
    settle: {
      eyebrow: "Settle",
      title: "Settle in after your visa",
      lede: "Tell us where you are and we'll open your checklist for the first 30 days, 90 days and year: AIMA, housing, healthcare and tax.",
      button: "Open my settling-in checklist →",
      checklistEyebrow: "Settle · After your visa",
      checklistTitle: (c) => `Settling in ${c}`,
    },
  };
  const PREPARE_PHASES = [
    { key: "basics", name: "Set up the basics", test: (d) => d <= -130 },
    { key: "docs", name: "Gather your documents and housing", test: (d) => d <= -100 },
    { key: "apply", name: "Submit your application", test: () => true },
  ];
  const modeOf = (stage) => (stage === "prepare" ? "prepare" : "settle");
  const activePhases = () => (ctx?.stage === "prepare" && countryHasPre ? PREPARE_PHASES : PHASES);

  function applyProfileMode(mode) {
    const copy = MODE_COPY[mode];
    document.getElementById("profile-eyebrow").textContent = copy.eyebrow;
    document.getElementById("profile-title").textContent = copy.title;
    document.getElementById("profile-lede").textContent = copy.lede;
    document.getElementById("btn-profile-submit").textContent = copy.button;
    const group = document.getElementById("profile-stage-group");
    const preparePill = document.getElementById("stage-pill-prepare");
    // Prepare has no stage question; Settle asks "visa approved" vs "already here".
    group.hidden = mode === "prepare";
    preparePill.hidden = mode !== "prepare";
    const checked = profileForm.querySelector("input[name=profileStage]:checked");
    if (mode === "prepare") {
      profileForm.querySelector("input[name=profileStage][value=prepare]").checked = true;
    } else if (!checked || checked.value === "prepare") {
      profileForm.querySelector("input[name=profileStage][value=approved]").checked = true;
    }
  }

  function open(key, { basis, from }) {
    const country = COUNTRIES[key];
    countryHasPre = country.steps.some((s) => s.pre);
    const steps = country.steps
      .filter((s) => !s.when || s.when(ctx))
      .filter((s) => stageAllows(s))
      .map((s) => ({ ...s, title: resolve(s.title), body: resolve(s.body) }))
      .sort((a, b) => a.days - b.days);
    if (current?.key !== key) resetSaveCard();
    current = { key, steps };
    basisText = basis;

    const copy = MODE_COPY[modeOf(ctx?.stage)];
    document.getElementById("settler-eyebrow").textContent = copy.checklistEyebrow;
    document.getElementById("settler-title").textContent = ctx?.stage === "prepare" && countryHasPre
      ? copy.checklistTitle(country.name)
      : MODE_COPY.settle.checklistTitle(country.name);
    document.getElementById("settler-basis").textContent = basis;
    returnTo = from;
    backLink.textContent = {
      results: "← Back to your results",
      settlerPicker: "← Change country or answers",
      profile: "← Edit your profile",
      intro: "← Back to home",
    }[from] || "← Back";
    moveDateInput.value = loadSaved(key).moveDate;

    render();
    window.BordersX.showScreen("settler");
  }

  // Plain text from the data file: "• " lines become real bullets, the rest paragraphs.
  function renderBody(text) {
    const wrap = document.createElement("div");
    wrap.className = "settler-body";
    let list = null;
    String(text).split("\n").forEach((raw) => {
      const line = raw.trim();
      if (!line) { list = null; return; }
      if (line.startsWith("•")) {
        if (!list) { list = document.createElement("ul"); list.className = "settler-bullets"; wrap.appendChild(list); }
        const li = document.createElement("li");
        li.textContent = line.replace(/^•\s*/, "");
        list.appendChild(li);
      } else {
        list = null;
        const p = document.createElement("p");
        p.textContent = line;
        wrap.appendChild(p);
      }
    });
    return wrap;
  }

  // Small request forms inside a step. Each posts one event to the same webhook;
  // the Zap's "no event" filter ignores them, so they need their own Zap to reach anyone.
  const INTRO_CONSENT = "I agree BordersX can share my email with the partner so they can contact me.";
  const INTRO_THANKS = "Thanks. We'll email you shortly to make the introduction.";
  const STEP_FORMS = {
    vfs: {
      event: "vfs_alert_request",
      title: "Get an alert when visa appointment slots open",
      button: "Join the alert list",
      success: "You're on the list. We'll email you when slot alerts go live.",
    },
    apostille: {
      event: "apostille_intro_request",
      title: "Request an intro to our trusted apostille provider and get a 10% discount.",
      button: "Request intro",
      consent: INTRO_CONSENT,
      success: INTRO_THANKS,
    },
    nif: {
      event: "nif_intro_request",
      title: "Want us to arrange your NIF from abroad? We'll introduce you to a trusted NIF service.",
      button: "Request an introduction",
      consent: INTRO_CONSENT,
      success: INTRO_THANKS,
    },
    bank: {
      event: "bank_intro_request",
      title: "Want an introduction to our contact at a Portuguese bank?",
      button: "Request an introduction",
      consent: INTRO_CONSENT,
      success: INTRO_THANKS,
    },
    insurance: {
      event: "insurance_intro_request",
      title: "Want an introduction to a trusted health insurance broker?",
      button: "Request an introduction",
      consent: INTRO_CONSENT,
      success: INTRO_THANKS,
    },
    lawyer: {
      event: "lawyer_intro_request",
      title: "Want a trusted immigration lawyer to review this or talk it through? Request an introduction.",
      button: "Request an introduction",
      consent: "I agree BordersX can share my email and these details with a trusted immigration lawyer so they can contact me. BordersX may receive a referral fee from the lawyer.",
      bookUrl: "https://bookings.cloud.microsoft/bookwithme/user/13b62a1bb5df45aeb62a8f333ee242fc%40prime-legalfirm.com/meetingtype/_gOw7yoKY0q-JQZCspnuJA2?anonymous&ismsaljsauthenabled=true",
      topics: ["Review my verdict or plan", "Check my documents before I apply", "A general conversation about my options"],
      success: INTRO_THANKS,
    },
    tax: {
      event: "tax_intro_request",
      title: "Want an introduction to a cross-border tax adviser?",
      button: "Request an introduction",
      consent: INTRO_CONSENT,
      success: INTRO_THANKS,
    },
  };

  function renderForm(kind, step, extra = {}) {
    const cfg = STEP_FORMS[kind];
    const form = document.createElement("form");
    form.className = "settler-alert";
    const label = document.createElement("strong");
    label.textContent = cfg.title;
    const row = document.createElement("div");
    row.className = "settler-alert-row";
    const input = document.createElement("input");
    input.type = "email";
    input.required = true;
    input.className = "text-input";
    input.placeholder = "you@example.com";
    input.setAttribute("aria-label", "Email address");
    input.value = extra.email || loadProfile()?.email || "";
    const btn = document.createElement("button");
    btn.type = "submit";
    btn.className = "btn btn-gold";
    btn.textContent = cfg.button;
    row.append(input, btn);
    let topic = null;
    if (cfg.topics) {
      topic = document.createElement("select");
      topic.className = "text-input";
      topic.setAttribute("aria-label", "What would you like help with?");
      cfg.topics.forEach((t) => topic.append(new Option(t, t)));
      form.append(label, topic, row);
    } else {
      form.append(label, row);
    }
    let consent = null;
    if (cfg.consent) {
      const wrap = document.createElement("label");
      wrap.className = "settler-consent";
      consent = document.createElement("input");
      consent.type = "checkbox";
      consent.required = true;
      const text = document.createElement("span");
      text.textContent = cfg.consent;
      wrap.append(consent, text);
      form.append(wrap);
    }
    const status = document.createElement("p");
    status.className = "save-status";
    status.setAttribute("role", "status");
    form.append(status);
    if (cfg.bookUrl) {
      const book = document.createElement("p");
      book.className = "settler-booklink";
      const a = document.createElement("a");
      a.href = cfg.bookUrl;
      a.target = "_blank";
      a.rel = "noopener noreferrer";
      a.textContent = "Or book a call directly with our trusted legal partner";
      book.append(a, " (opens their booking page; they handle the details you enter there). BordersX may receive a referral fee if you book.");
      form.append(book);
    }
    form.addEventListener("submit", async (e) => {
      e.preventDefault();
      btn.disabled = true;
      const profile = loadProfile();
      try {
        const res = await fetch(REQUEST_HOOK_URL, {
          method: "POST",
          body: JSON.stringify({
            event: cfg.event,
            source: window.BordersX?.source || "",
            email: input.value.trim(),
            consentToShare: consent ? consent.checked : false,
            nationality: extra.nationality || profile?.nationality || "",
            visaType: extra.visaType || profile?.visaType || "",
            stage: ctx?.stage || "",
            family: !!ctx?.family,
            step: step.id,
            topic: topic ? topic.value : "",
            savedAt: new Date().toISOString(),
          }),
        });
        if (!res.ok) throw new Error(`HTTP ${res.status}`);
        row.hidden = true;
        if (topic) topic.hidden = true;
        if (form.querySelector(".settler-consent")) form.querySelector(".settler-consent").hidden = true;
        status.classList.remove("is-error");
        status.textContent = cfg.success;
      } catch {
        status.classList.add("is-error");
        status.textContent = "Something went wrong. Try again.";
        btn.disabled = false;
      }
    });
    return form;
  }

  // A small "talk to a lawyer" button that reveals the intro form on demand.
  function renderLawyerToggle(step, extra = {}, label = "Talk to a trusted immigration lawyer") {
    const wrap = document.createElement("div");
    wrap.className = "lawyer-toggle";
    const btn = document.createElement("button");
    btn.type = "button";
    btn.className = "btn btn-ghost";
    btn.textContent = label;
    btn.setAttribute("aria-expanded", "false");
    btn.addEventListener("click", () => {
      if (wrap.querySelector("form")) {
        wrap.querySelector("form").hidden = !wrap.querySelector("form").hidden;
      } else {
        wrap.append(renderForm("lawyer", step, extra));
      }
      const open = wrap.querySelector("form") && !wrap.querySelector("form").hidden;
      btn.setAttribute("aria-expanded", String(!!open));
    });
    wrap.append(btn);
    return wrap;
  }

  function render() {
    const lawyerSlot = document.getElementById("settler-lawyer");
    if (lawyerSlot && !lawyerSlot.dataset.ready) {
      lawyerSlot.dataset.ready = "1";
      const h = document.createElement("h3");
      h.textContent = "Talk to a lawyer";
      const p = document.createElement("p");
      p.textContent = "Want a professional to check your plan or your documents? We can introduce you to a trusted immigration lawyer.";
      lawyerSlot.append(h, p, renderLawyerToggle({ id: "checklist" }));
    }
    const saved = loadSaved(current.key);
    const done = new Set(saved.done);
    const today = new Date();
    today.setHours(0, 0, 0, 0);
    phasesEl.innerHTML = "";

    const phases = activePhases();
    phases.forEach((phase) => {
      const steps = current.steps.filter((s) => phases.find((p) => p.test(s.days)) === phase);
      if (steps.length === 0) return;

      const section = document.createElement("section");
      section.className = "settler-phase";
      section.dataset.phase = phase.key;
      const header = document.createElement("div");
      header.className = "settler-phase-header";
      const h2 = document.createElement("h2");
      h2.textContent = phase.name;
      const count = document.createElement("span");
      count.className = "settler-phase-count";
      header.append(h2, count);

      const list = document.createElement("ol");
      list.className = "settler-steps";
      steps.forEach((step) => {
        const li = document.createElement("li");
        li.className = "settler-step";
        li.classList.toggle("is-done", done.has(step.id));

        const top = document.createElement("div");
        top.className = "settler-step-top";
        const title = document.createElement("h3");
        title.textContent = step.title;
        const due = document.createElement("span");
        due.className = "settler-due";
        const date = deadlineDate(saved.moveDate, step.days);
        due.textContent = ctx?.stage === "arrived" && step.days < 0
          ? "Do this now"
          : date
          ? `${formatDeadline(step.days)} · ${date.toLocaleDateString(undefined, { day: "numeric", month: "short", year: "numeric" })}`
          : formatDeadline(step.days);
        if (date && date < today) due.classList.add("is-overdue");
        top.append(title, due);

        const body = renderBody(step.body);

        const footer = document.createElement("div");
        footer.className = "settler-step-footer";
        const links = document.createElement("div");
        links.className = "settler-links";
        const linkKeys = typeof step.links === "function" ? step.links(ctx) : step.links || [];
        linkKeys.forEach((linkKey) => {
          const aff = AFFILIATES[linkKey];
          if (!aff) return;
          const a = document.createElement("a");
          a.className = "settler-link";
          a.href = aff.url;
          a.target = "_blank";
          a.rel = "sponsored noopener noreferrer";
          a.textContent = `${aff.label} →`;
          links.appendChild(a);
        });
        const check = document.createElement("label");
        check.className = "settler-check";
        const box = document.createElement("input");
        box.type = "checkbox";
        box.checked = done.has(step.id);
        box.dataset.step = step.id;
        const checkText = document.createElement("span");
        checkText.textContent = box.checked ? "Done" : "Mark as done";
        check.append(box, checkText);
        footer.append(links, check);

        const tips = (step.tips || []).filter((t) => !t.when || t.when(ctx)).map((t) => {
          const tip = document.createElement("p");
          tip.className = "settler-tip";
          tip.textContent = t.text;
          return tip;
        });

        li.append(top, body, ...tips);
        if (step.form) li.append(renderForm(step.form, step));
        if (step.lawyer) li.append(renderLawyerToggle(step));
        li.append(footer);
        list.appendChild(li);
      });

      section.append(header, list);
      phasesEl.appendChild(section);
    });

    updateProgress();
  }

  // The save card appears once enough steps are done to be worth keeping,
  // right after the phase the user just ticked in, so it lands where they're
  // looking rather than at the top of a long checklist.
  function placeSaveCard(complete, tickedBox) {
    const wasHidden = saveCard.hidden;
    saveCard.hidden = complete < SAVE_CARD_MIN_DONE;
    if (saveCard.hidden) return;
    const anchor = tickedBox?.closest(".settler-phase")
      || (phasesEl.contains(saveCard) ? null : phasesEl.querySelector(".settler-phase:last-of-type"));
    if (anchor && anchor.nextElementSibling !== saveCard) anchor.after(saveCard);
    if (wasHidden && tickedBox) saveCard.scrollIntoView({ behavior: "smooth", block: "nearest" });
  }

  function resetSaveCard() {
    saveForm.hidden = false;
    saveStatus.textContent = "";
    saveStatus.classList.remove("is-error");
  }

  function updateProgress(tickedBox) {
    const done = new Set(loadSaved(current.key).done);
    const total = current.steps.length;
    const complete = current.steps.filter((s) => done.has(s.id)).length;
    const pct = total ? Math.round((complete / total) * 100) : 0;
    document.getElementById("settler-progress-label").textContent = `${complete} of ${total} steps done`;
    document.getElementById("settler-progress-pct").textContent = `${pct}%`;
    document.getElementById("settler-progress-fill").style.width = `${pct}%`;
    document.getElementById("settler-progress").setAttribute("aria-valuenow", pct);

    phasesEl.querySelectorAll(".settler-phase").forEach((section) => {
      const boxes = section.querySelectorAll("input[type=checkbox]");
      const checked = section.querySelectorAll("input[type=checkbox]:checked").length;
      section.querySelector(".settler-phase-count").textContent = `${checked}/${boxes.length}`;
    });
    placeSaveCard(complete, tickedBox);
  }

  phasesEl.addEventListener("change", (e) => {
    const box = e.target;
    if (!box.dataset.step) return;
    const saved = loadSaved(current.key);
    const done = new Set(saved.done);
    if (box.checked) done.add(box.dataset.step);
    else done.delete(box.dataset.step);
    save(current.key, { ...saved, done: [...done] });
    saveProgress([...done]);
    box.closest(".settler-step").classList.toggle("is-done", box.checked);
    box.nextElementSibling.textContent = box.checked ? "Done" : "Mark as done";
    updateProgress(box.checked ? box : null);
  });

  moveDateInput.addEventListener("change", () => {
    save(current.key, { ...loadSaved(current.key), moveDate: moveDateInput.value });
    render();
  });

  const openFromResults = (key) => {
    open(key, {
      basis: planLabels[key] ? `Built for ${planLabels[key]}` : "Built from your answers",
      from: "results",
    });
  };
  // Each country card opens its checklist directly; the Step 2 card opens the
  // first one (the country your plans point to, when any do).
  choicesEl.addEventListener("click", (e) => {
    const card = e.target.closest(".settler-choice");
    if (card) openFromResults(card.dataset.key);
  });
  document.getElementById("btn-settler-card").addEventListener("click", () => {
    const first = choicesEl.querySelector(".settler-choice");
    if (first) openFromResults(first.dataset.key);
  });

  const b64 = {
    enc: (obj) => btoa(unescape(encodeURIComponent(JSON.stringify(obj)))).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, ""),
    dec: (str) => JSON.parse(decodeURIComponent(escape(atob(str.replace(/-/g, "+").replace(/_/g, "/"))))),
  };
  function buildResumeUrl() {
    const saved = loadSaved(current.key);
    const payload = {
      k: current.key,
      c: { eu: !!ctx.eu, british: !!ctx.british, american: !!ctx.american, family: !!ctx.family, passive: !!ctx.passive, entrepreneur: !!ctx.entrepreneur, stage: ctx.stage || "prepare" },
      d: saved.done,
      m: saved.moveDate || "",
    };
    return `${location.origin}/settler?r=${b64.enc(payload)}`;
  }
  // Opens the checklist from an emailed link. Returns false when there is nothing valid to open.
  function resumeFromUrl() {
    const raw = new URLSearchParams(location.search).get("r");
    if (!raw) return false;
    try {
      const p = b64.dec(raw);
      if (!COUNTRIES[p.k]) return false;
      const stage = ["prepare", "approved", "arrived"].includes(p.c?.stage) ? p.c.stage : "prepare";
      ctx = {
        eu: !!p.c.eu, british: !!p.c.british, american: !!p.c.american, family: !!p.c.family,
        passive: !!p.c.passive, entrepreneur: !!p.c.entrepreneur, stage,
      };
      const ids = new Set(COUNTRIES[p.k].steps.map((x) => x.id));
      const done = Array.isArray(p.d) ? p.d.filter((id) => ids.has(id)) : [];
      const moveDate = /^\d{4}-\d{2}-\d{2}$/.test(p.m || "") ? p.m : "";
      save(p.k, { done, moveDate });
      open(p.k, { basis: `Restored from your saved link · ${STAGE_LABELS[stage]}`, from: "intro" });
      return true;
    } catch {
      return false;
    }
  }

  saveForm.addEventListener("submit", async (e) => {
    e.preventDefault();
    const submit = document.getElementById("save-submit");
    const done = new Set(loadSaved(current.key).done);
    submit.disabled = true;
    saveStatus.textContent = "";
    saveStatus.classList.remove("is-error");
    try {
      // Sent as text/plain: Zapier parses the JSON body either way, and a
      // simple request skips the CORS preflight its hooks don't answer.
      const res = await fetch(SAVE_HOOK_URL, {
        method: "POST",
        body: JSON.stringify({
          email: document.getElementById("save-email").value.trim(),
          source: window.BordersX?.source || "",
          country: current.key,
          visaType: COUNTRIES[current.key].tagline,
          completedCount: current.steps.filter((s) => done.has(s.id)).length,
          // Everything needed to rebuild this checklist, so the emailed link works on any device.
          resumeUrl: buildResumeUrl(),
          savedAt: new Date().toISOString(),
        }),
      });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      saveForm.hidden = true;
      saveStatus.textContent = "Saved — check your inbox";
    } catch {
      saveStatus.textContent = "Something went wrong — try again";
      saveStatus.classList.add("is-error");
    } finally {
      submit.disabled = false;
    }
  });

  // ── Homepage resume banner ──

  document.getElementById("resume-link").addEventListener("click", () => {
    const progress = loadProgress();
    if (!progress) return;
    ctx = progress.ctx || {};
    open(progress.country, { basis: progress.basis || "", from: "intro" });
  });

  document.getElementById("resume-dismiss").addEventListener("click", () => {
    try {
      sessionStorage.setItem(BANNER_DISMISSED_KEY, "1");
    } catch {
      // can't remember the dismissal — just hide it for now
    }
    resumeBanner.hidden = true;
  });

  backLink.addEventListener("click", () => {
    window.BordersX.showScreen(returnTo);
  });

  // ── Direct entry: homepage → picker → checklist ──

  const PASSPORT_LABELS = { British: "British", American: "American", EU: "EU", Other: "non-EU" };

  function renderPickerCountries() {
    const el = document.getElementById("picker-countries");
    Object.entries(COUNTRIES).forEach(([key, country]) => {
      const label = document.createElement("label");
      label.className = "settler-choice";
      const input = document.createElement("input");
      input.type = "radio";
      input.name = "pickerCountry";
      input.value = key;
      input.required = true;
      const name = document.createElement("strong");
      name.textContent = displayName(key);
      const sub = document.createElement("span");
      sub.textContent = country.tagline;
      label.append(input, name, sub);
      el.appendChild(label);
    });
  }

  function pickerValues() {
    const data = new FormData(pickerForm);
    return {
      country: data.get("pickerCountry"),
      passport: data.get("pickerPassport"),
      family: data.get("pickerFamily") === "family",
      passive: data.get("pickerIncome") === "passive",
    };
  }

  pickerForm.addEventListener("change", () => {
    const v = pickerValues();
    pickerSubmit.disabled = !(v.country && v.passport);
  });

  pickerForm.addEventListener("submit", (e) => {
    e.preventDefault();
    const v = pickerValues();
    if (!v.country || !v.passport) return;
    ctx = {
      eu: v.passport === "EU",
      british: v.passport === "British",
      american: v.passport === "American",
      family: v.family,
      passive: v.passive,
      entrepreneur: v.entrepreneur || false,
    };
    open(v.country, {
      basis: [
        `${PASSPORT_LABELS[v.passport]} passport`,
        v.family ? "Moving with family" : "Moving alone",
        v.passive ? "Pension, savings or investment income" : v.entrepreneur ? "Entrepreneur / business income" : "Working income",
      ].join(" · "),
      from: "settlerPicker",
    });
  });

  // ── Direct entry: homepage Settler card → profile form → checklist ──

  const VISA_LABELS = {
    D7: "D7 visa (passive income)",
    D8: "D8 visa (digital nomad)",
    D2: "D2 visa (entrepreneur)",
  };
  const profileForm = document.getElementById("profile-form");
  const profileSubmit = document.getElementById("btn-profile-submit");
  const nationalityOther = document.getElementById("profile-nationality-other");
  const profileEmail = document.getElementById("profile-email");
  const profileVisaGroup = document.getElementById("profile-visa-group");
  const profileEuNote = document.getElementById("profile-eu-note");

  // Kept in localStorage for now, so a returning visitor goes straight back
  // to their checklist; a blocked storage just means asking again.
  function loadProfile() {
    try {
      const profile = JSON.parse(localStorage.getItem(PROFILE_KEY));
      if (!profile || !COUNTRIES[profile?.destination]) return null;
      // EU nationals have no visaType — that's valid
      if (profile.nationality !== "EU" && !VISA_LABELS[profile.visaType]) return null;
      return profile;
    } catch {
      return null;
    }
  }

  function storeProfile(profile) {
    try {
      localStorage.setItem(PROFILE_KEY, JSON.stringify(profile));
    } catch {
      // storage unavailable — the profile lasts for this visit only
    }
  }

  function profileValues() {
    const data = new FormData(profileForm);
    const choice = data.get("profileNationality");
    return {
      nationality: choice === "Other" ? nationalityOther.value.trim() : choice,
      destination: data.get("profileDestination"),
      visaType: data.get("profileVisa"),
      stage: data.get("profileStage") || "prepare",
      email: profileEmail.value.trim(),
    };
  }

  function openFromProfile(profile) {
    const isEu = profile.nationality === "EU";
    ctx = {
      eu: isEu,
      british: profile.nationality === "British",
      american: profile.nationality === "American",
      family: false,
      // EU nationals register residency directly — passive is irrelevant
      passive: isEu ? false : profile.visaType === "D7",
      entrepreneur: !isEu && profile.visaType === "D2",
      stage: profile.stage || "prepare",
    };
    document.getElementById("save-email").value = profile.email;
    const basisLabel = isEu
      ? "EU citizen · Residency registration"
      : `${profile.nationality} passport · ${VISA_LABELS[profile.visaType]}`;
    open(profile.destination, { basis: `${basisLabel} · ${STAGE_LABELS[ctx.stage] || STAGE_LABELS.prepare}`, from: "profile" });
  }

  function fillProfileForm(profile) {
    const preset = ["British", "American", "EU"].includes(profile.nationality);
    const choice = preset ? profile.nationality : "Other";
    profileForm.querySelector(`input[name=profileNationality][value="${choice}"]`).checked = true;
    nationalityOther.hidden = preset;
    nationalityOther.value = preset ? "" : profile.nationality;
    const isEu = profile.nationality === "EU";
    profileVisaGroup.hidden = isEu;
    profileEuNote.hidden = !isEu;
    if (!isEu) {
      const visa = profileForm.querySelector(`input[name=profileVisa][value="${profile.visaType}"]`);
      if (visa) visa.checked = true;
    }
    const stageInput = profileForm.querySelector(`input[name=profileStage][value="${profile.stage || "prepare"}"]`);
    if (stageInput) stageInput.checked = true;
    profileEmail.value = profile.email || "";
    profileSubmit.disabled = false;
  }

  function updateProfileForm() {
    const data = new FormData(profileForm);
    const otherChosen = data.get("profileNationality") === "Other";
    const isEu = data.get("profileNationality") === "EU";
    nationalityOther.hidden = !otherChosen;
    nationalityOther.required = otherChosen;
    // EU citizens don't pick a visa type — hide that group and show the note instead
    profileVisaGroup.hidden = isEu;
    profileEuNote.hidden = !isEu;
    const v = profileValues();
    const visaOk = isEu || !!v.visaType;
    profileSubmit.disabled = !(v.nationality && v.destination && visaOk && profileEmail.validity.valid && v.email);
  }

  profileForm.addEventListener("input", updateProfileForm);
  profileForm.addEventListener("change", updateProfileForm);

  profileForm.addEventListener("submit", (e) => {
    e.preventDefault();
    if (!profileForm.reportValidity()) return;
    const previous = loadProfile();
    const profile = { ...profileValues(), savedAt: new Date().toISOString() };
    const unchanged = previous
      && ["nationality", "destination", "visaType", "stage", "email"].every((k) => previous[k] === profile[k]);
    if (unchanged) {
      openFromProfile(previous);
      return;
    }
    storeProfile(profile);
    // Fire-and-forget: the checklist opens whether or not Zapier answers.
    // text/plain for the same no-preflight reason as the save form above.
    // Only new or edited profiles are sent, so a returning visitor who just
    // confirms their answers doesn't trigger another signup.
    fetch(SAVE_HOOK_URL, {
      method: "POST",
      keepalive: true,
      body: JSON.stringify({
        event: previous ? "profile_updated" : "profile_created",
        source: window.BordersX?.source || "",
        email: profile.email,
        nationality: profile.nationality,
        country: profile.destination,
        visaType: profile.visaType,
        stage: profile.stage || "prepare",
        savedAt: profile.savedAt,
      }),
    }).catch(() => {});
    openFromProfile(profile);
  });

  document.getElementById("btn-profile-back").addEventListener("click", () => {
    window.BordersX.showScreen("intro");
  });

  // Entry to the Settler flow (homepage card or /settler): the profile form
  // always shows first, prefilled for a returning visitor.
  function start(opts = {}) {
    const profile = loadProfile();
    if (profile) fillProfileForm(profile);
    // The entry button decides the module; a bare /settler visit is Settle.
    const stage = opts.stage || (profile && profile.stage) || "approved";
    const stageInput = profileForm.querySelector(`input[name=profileStage][value="${stage}"]`);
    if (stageInput) stageInput.checked = true;
    applyProfileMode(modeOf(stage));
    window.BordersX.showScreen("profile");
  }

  renderPickerCountries();
  refreshResumeBanner();

  // Renders the lawyer-introduction form into a container (used on the results page).
  function renderLawyerInto(container, extra) {
    container.innerHTML = "";
    container.append(renderLawyerToggle({ id: "results" }, extra || {}, "Or request an introduction to a lawyer"));
  }

  window.Settler = { setup, refreshResumeBanner, start, resumeFromUrl, renderLawyerInto };
})();
