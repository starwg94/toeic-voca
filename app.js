/* 나만의 토익 보카 PWA Application */
(() => {
  "use strict";

  const STORAGE_KEY = "toeic_voca_state_v2";
  const LEGACY_STORAGE_KEY = "toeic_voca_state_v1";
  const VOCAB = window.TOEIC_VOCAB_DATA || { courses: [], words: [] };
  const WORDS = VOCAB.words || [];
  const COURSES = VOCAB.courses || [];
  const WORD_MAP = new Map(WORDS.map((w) => [w.id, w]));

  const DEFAULT_STATE = {
    activeTab: "viewHome",
    course: "core",
    day: 1,
    partFilter: "ALL",
    statusFilter: "all",
    hideMode: "meaning",
    quizMode: "en2ko",
    settings: {
      theme: "light",
      accent: "en-US",
      rate: 1,
      autoSpeak: false,
      fontSize: "normal",
    },
    radio: {
      minutes: 30,
      course: "ALL",
      scope: "all_days",
      style: "en_wait_ko",
      gapMs: 2500,
      order: "shuffle",
    },
    progress: {
      // wordId: { mastered: bool, weak: bool, checks: number, lastCheck: 'YYYY-MM-DD', note: string }
    },
    stats: {
      dailyCounts: {}, // 'YYYY-MM-DD': number
    },
  };

  let state = loadState();
  let autoPlayTimer = null;
  let autoPlayActive = false;
  let autoPlayQueue = [];
  let autoPlayIndex = 0;

  let radioRuntime = {
    active: false,
    paused: false,
    queue: [],
    idx: 0,
    remainingSec: 1800,
    spokenCount: 0,
    stepTimer: null,
    clockTimer: null,
    watchdogTimer: null,
    wakeLock: null,
    setupCollapsed: false,
    runToken: 0,
  };

  let fcDeck = [];
  let fcIndex = 0;
  let fcFlipped = false;
  let fcKnownCount = 0;
  let fcReviewCount = 0;

  let quizSession = null;
  let editingNoteWordId = null;

  // ---------- Utilities ----------
  function todayStr() {
    const d = new Date();
    const y = d.getFullYear();
    const m = String(d.getMonth() + 1).padStart(2, "0");
    const day = String(d.getDate()).padStart(2, "0");
    return `${y}-${m}-${day}`;
  }

  function escapeHtml(str) {
    return String(str ?? "")
      .replace(/&/g, "&amp;")
      .replace(/</g, "&lt;")
      .replace(/>/g, "&gt;")
      .replace(/"/g, "&quot;")
      .replace(/'/g, "&#39;");
  }

  function loadState() {
    try {
      const raw = localStorage.getItem(STORAGE_KEY);
      if (!raw) {
        const legacyRaw = localStorage.getItem(LEGACY_STORAGE_KEY);
        if (legacyRaw) {
          const legacy = JSON.parse(legacyRaw);
          return {
            ...structuredClone(DEFAULT_STATE),
            ...legacy,
            hideMode: "meaning",
            settings: { ...DEFAULT_STATE.settings, ...(legacy.settings || {}) },
            progress: legacy.progress || {},
            stats: { dailyCounts: (legacy.stats && legacy.stats.dailyCounts) || {} },
          };
        }
        return structuredClone(DEFAULT_STATE);
      }
      const parsed = JSON.parse(raw);
      return {
        ...structuredClone(DEFAULT_STATE),
        ...parsed,
        settings: { ...DEFAULT_STATE.settings, ...(parsed.settings || {}) },
        radio: { ...DEFAULT_STATE.radio, ...(parsed.radio || {}) },
        progress: parsed.progress || {},
        stats: { dailyCounts: (parsed.stats && parsed.stats.dailyCounts) || {} },
      };
    } catch {
      return structuredClone(DEFAULT_STATE);
    }
  }

  function saveState() {
    try {
      localStorage.setItem(STORAGE_KEY, JSON.stringify(state));
    } catch {
      // Ignore storage quota errors cleanly
    }
  }

  function getWordProg(id) {
    return state.progress[id] || { mastered: false, weak: false, checks: 0, lastCheck: "", note: "" };
  }

  function updateWordProg(id, updater) {
    const prev = getWordProg(id);
    const next = updater({ ...prev });
    if (!next.mastered && !next.weak && !next.checks && !next.note) {
      delete state.progress[id];
    } else {
      state.progress[id] = next;
    }
    const today = todayStr();
    state.stats.dailyCounts[today] = (state.stats.dailyCounts[today] || 0) + 1;
    saveState();
  }

  function calcStreak() {
    const counts = state.stats.dailyCounts || {};
    let streak = 0;
    const cursor = new Date();
    for (let i = 0; i < 365; i++) {
      const y = cursor.getFullYear();
      const m = String(cursor.getMonth() + 1).padStart(2, "0");
      const d = String(cursor.getDate()).padStart(2, "0");
      const key = `${y}-${m}-${d}`;
      if ((counts[key] || 0) > 0) {
        streak++;
      } else if (i > 0) {
        break;
      }
      cursor.setDate(cursor.getDate() - 1);
    }
    return streak;
  }

  function showToast(msg) {
    const el = document.getElementById("toast");
    el.textContent = msg;
    el.classList.remove("hidden");
    clearTimeout(showToast._t);
    showToast._t = setTimeout(() => el.classList.add("hidden"), 2200);
  }

  // ---------- TTS Speech ----------
  function speakWord(text, onEnd) {
    if (!("speechSynthesis" in window)) {
      if (onEnd) onEnd();
      return;
    }
    window.speechSynthesis.cancel();
    const clean = text.replace(/\(=.*?\)/g, "").replace(/\s+/g, " ").trim();
    const utter = new SpeechSynthesisUtterance(clean);
    utter.lang = state.settings.accent || "en-US";
    utter.rate = Number(state.settings.rate) || 1;
    if (onEnd) {
      utter.onend = onEnd;
      utter.onerror = onEnd;
    }
    window.speechSynthesis.speak(utter);
  }

  function stopAutoPlay() {
    autoPlayActive = false;
    clearTimeout(autoPlayTimer);
    if ("speechSynthesis" in window) window.speechSynthesis.cancel();
    document.getElementById("btnAutoPlayStatus").classList.add("hidden");
    const btn = document.getElementById("btnListAutoSpeak");
    if (btn) btn.textContent = "🔊 연속 듣기";
    document.querySelectorAll(".word-card.is-speaking").forEach((el) => el.classList.remove("is-speaking"));
  }

  // ---------- Theme & Settings ----------
  function applySettings() {
    document.documentElement.setAttribute("data-theme", state.settings.theme);
    const scaleMap = { normal: "1", large: "1.12", xlarge: "1.24" };
    document.documentElement.style.setProperty("--word-scale", scaleMap[state.settings.fontSize] || "1");

    document.getElementById("settingAccent").value = state.settings.accent;
    document.getElementById("settingRate").value = String(state.settings.rate);
    document.getElementById("settingAutoSpeak").checked = Boolean(state.settings.autoSpeak);
    document.getElementById("settingFontSize").value = state.settings.fontSize;
  }

  // ---------- Navigation ----------
  function switchTab(tabId) {
    stopAutoPlay();
    state.activeTab = tabId;
    saveState();

    document.querySelectorAll(".tab-view").forEach((sec) => {
      sec.classList.toggle("active", sec.id === tabId);
    });
    document.querySelectorAll(".nav-item").forEach((btn) => {
      btn.classList.toggle("active", btn.dataset.tab === tabId);
    });

    const headerTitle = document.getElementById("headerTitle");
    const headerSub = document.getElementById("headerSubtitle");
    const courseObj = COURSES.find((c) => c.id === state.course);

    if (tabId === "viewHome") {
      headerTitle.textContent = "나만의 토익 보카";
      headerSub.textContent = `총 ${WORDS.length.toLocaleString()}단어 · Day 1~30`;
      renderHome();
    } else if (tabId === "viewList") {
      headerTitle.textContent = courseObj ? courseObj.name : "단어장";
      headerSub.textContent = `Day ${state.day} 학습`;
      renderListView();
    } else if (tabId === "viewFlashcard") {
      headerTitle.textContent = "플래시카드";
      headerSub.textContent = "터치해서 뜻 확인 · 좌우 스와이프";
      syncFlashcardSelectors();
      buildFlashcardDeck();
    } else if (tabId === "viewQuiz") {
      headerTitle.textContent = "토익 단어 퀴즈";
      headerSub.textContent = "맞춤형 테스트 · 오답 체크";
      syncQuizSelectors();
    }
  }

  // ---------- Home View ----------
  function renderHome() {
    let masteredTotal = 0;
    let weakTotal = 0;
    for (const w of WORDS) {
      const p = state.progress[w.id];
      if (p?.mastered) masteredTotal++;
      if (p?.weak) weakTotal++;
    }
    const pct = WORDS.length ? Math.round((masteredTotal / WORDS.length) * 100) : 0;
    const todayCount = state.stats.dailyCounts[todayStr()] || 0;

    document.getElementById("streakBadge").textContent = `🔥 ${calcStreak()}일 연속 학습`;
    document.getElementById("overallMasteryPct").textContent = `${pct}%`;
    document.getElementById("overallMasterySub").textContent = `${masteredTotal.toLocaleString()} / ${WORDS.length.toLocaleString()} 단어 암기 · 오늘 ${todayCount}회 학습`;
    document.getElementById("weakCountBadge").textContent = String(weakTotal);

    const circumference = 2 * Math.PI * 28;
    const offset = circumference * (1 - pct / 100);
    document.getElementById("overallRingCircle").style.strokeDashoffset = String(offset);

    const listEl = document.getElementById("courseCardsList");
    listEl.innerHTML = COURSES.map((c) => {
      const subset = WORDS.filter((w) => w.course === c.id);
      const done = subset.filter((w) => state.progress[w.id]?.mastered).length;
      const weak = subset.filter((w) => state.progress[w.id]?.weak).length;
      const cpct = subset.length ? Math.round((done / subset.length) * 100) : 0;
      return `
        <button class="course-card" data-course="${escapeHtml(c.id)}" type="button">
          <div class="course-card-top">
            <span class="course-card-title">${escapeHtml(c.name)}</span>
            <span class="course-card-pct">${cpct}% (${done}/${subset.length})</span>
          </div>
          <div class="course-card-sub">${escapeHtml(c.subtitle)}${weak ? ` · 체크 ${weak}개` : ""}</div>
          <div class="bar-track"><div class="bar-fill" style="width:${cpct}%"></div></div>
        </button>
      `;
    }).join("");

    listEl.querySelectorAll(".course-card").forEach((btn) => {
      btn.addEventListener("click", () => {
        state.course = btn.dataset.course;
        state.partFilter = "ALL";
        switchTab("viewList");
      });
    });
  }

  function handleGlobalSearch(query) {
    const q = query.trim().toLowerCase();
    const resBox = document.getElementById("globalSearchResults");
    const dash = document.getElementById("homeDashboard");
    const clearBtn = document.getElementById("btnClearGlobalSearch");

    clearBtn.classList.toggle("hidden", !q);
    if (!q) {
      resBox.classList.add("hidden");
      dash.classList.remove("hidden");
      resBox.innerHTML = "";
      return;
    }

    dash.classList.add("hidden");
    resBox.classList.remove("hidden");

    const matches = WORDS.filter(
      (w) =>
        w.word.toLowerCase().includes(q) ||
        w.meaning.toLowerCase().includes(q) ||
        (w.confusable && w.confusable.toLowerCase().includes(q)) ||
        (state.progress[w.id]?.note || "").toLowerCase().includes(q)
    ).slice(0, 60);

    if (!matches.length) {
      resBox.innerHTML = `<div class="empty-state">검색 결과가 없습니다.</div>`;
      return;
    }

    resBox.innerHTML = matches.map((w) => renderWordCardHtml(w, true)).join("");
    bindWordCardEvents(resBox);
  }

  // ---------- Word List View ----------
  function getCourseParts(courseId) {
    if (courseId === "core") return ["ALL"];
    if (courseId === "intermediate") return ["ALL", "LC", "RC"];
    return ["ALL", "LC", "Part 5,6", "Part 7"];
  }

  function getFilteredListWords() {
    return WORDS.filter((w) => {
      if (w.course !== state.course) return false;
      if (w.day !== state.day) return false;
      if (state.partFilter !== "ALL" && w.part !== state.partFilter) return false;
      const p = getWordProg(w.id);
      if (state.statusFilter === "unmastered" && p.mastered) return false;
      if (state.statusFilter === "weak" && !p.weak) return false;
      if (state.statusFilter === "mastered" && !p.mastered) return false;
      return true;
    });
  }

  function renderListView() {
    // Course tabs
    const tabsEl = document.getElementById("listCourseTabs");
    tabsEl.innerHTML = COURSES.map(
      (c) =>
        `<button class="seg-btn ${c.id === state.course ? "active" : ""}" data-course="${escapeHtml(c.id)}" type="button">${escapeHtml(c.name)}</button>`
    ).join("");
    tabsEl.querySelectorAll(".seg-btn").forEach((b) => {
      b.addEventListener("click", () => {
        state.course = b.dataset.course;
        state.partFilter = "ALL";
        saveState();
        document.getElementById("headerTitle").textContent = COURSES.find((c) => c.id === state.course)?.name || "단어장";
        renderListView();
      });
    });

    // Day pills
    document.getElementById("currentDayLabel").textContent = `Day ${state.day}`;
    document.getElementById("headerSubtitle").textContent = `Day ${state.day} 학습`;
    const strip = document.getElementById("dayPillsStrip");
    strip.innerHTML = Array.from({ length: 30 }, (_, i) => {
      const d = i + 1;
      const dayWords = WORDS.filter((w) => w.course === state.course && w.day === d);
      const allDone = dayWords.length > 0 && dayWords.every((w) => state.progress[w.id]?.mastered);
      return `<button class="day-pill ${d === state.day ? "active" : ""} ${allDone ? "done" : ""}" data-day="${d}" type="button">D${d}</button>`;
    }).join("");

    strip.querySelectorAll(".day-pill").forEach((b) => {
      b.addEventListener("click", () => {
        state.day = Number(b.dataset.day);
        saveState();
        renderListView();
      });
    });
    const activePill = strip.querySelector(".day-pill.active");
    if (activePill) activePill.scrollIntoView({ inline: "center", block: "nearest" });

    // Part filter chips
    const parts = getCourseParts(state.course);
    if (!parts.includes(state.partFilter)) state.partFilter = "ALL";
    const partEl = document.getElementById("partFilterChips");
    partEl.innerHTML = parts
      .map(
        (p) =>
          `<button class="part-chip ${p === state.partFilter ? "active" : ""}" data-part="${escapeHtml(p)}" type="button">${p === "ALL" ? "전체 파트" : escapeHtml(p)}</button>`
      )
      .join("");
    partEl.querySelectorAll(".part-chip").forEach((b) => {
      b.addEventListener("click", () => {
        state.partFilter = b.dataset.part;
        saveState();
        renderListView();
      });
    });

    // Hide toggles & status chips sync
    document.querySelectorAll(".mini-toggle").forEach((b) => {
      b.classList.toggle("active", b.dataset.hide === state.hideMode);
    });
    document.querySelectorAll(".status-chip").forEach((b) => {
      b.classList.toggle("active", b.dataset.status === state.statusFilter);
    });

    // Word list
    const filtered = getFilteredListWords();
    document.getElementById("listCountText").textContent = `${filtered.length}개`;
    const container = document.getElementById("wordListContainer");
    if (!filtered.length) {
      container.innerHTML = `<div class="empty-state">해당 조건에 맞는 단어가 없습니다.<br/><small>필터를 변경해 보세요.</small></div>`;
      return;
    }

    container.innerHTML = filtered.map((w) => renderWordCardHtml(w, false)).join("");
    bindWordCardEvents(container);
  }

  function renderWordCardHtml(w, showCourseTag) {
    const p = getWordProg(w.id);
    const courseName = COURSES.find((c) => c.id === w.course)?.name || "";
    const hideWord = !showCourseTag && state.hideMode === "word";
    const hideMeaning = !showCourseTag && state.hideMode === "meaning";
    const cls = ["word-card", p.mastered ? "is-mastered" : "", p.weak ? "is-weak" : ""].filter(Boolean).join(" ");

    return `
      <article class="${cls}" data-id="${escapeHtml(w.id)}">
        <div class="word-card-top">
          <div class="word-main-col">
            <div class="word-badges-row">
              ${showCourseTag ? `<span class="badge">${escapeHtml(courseName)} · D${w.day}</span>` : ""}
              ${w.part !== "Core" ? `<span class="badge badge-part">${escapeHtml(w.part)}</span>` : ""}
              ${w.meaningCount > 1 ? `<span class="badge badge-multi">다의어 ${w.meaningCount}</span>` : ""}
              ${w.pronHint ? `<span class="badge badge-pron">발음: ${escapeHtml(w.pronHint)}</span>` : ""}
              ${p.checks > 0 ? `<span class="badge badge-review">체크 ${p.checks}회${p.lastCheck ? ` (${escapeHtml(p.lastCheck.slice(5))})` : ""}</span>` : ""}
            </div>
            <div class="word-title-row">
              <span class="word-text ${hideWord ? "masked" : ""}" data-role="reveal-word">${escapeHtml(w.word)}</span>
              <button class="speak-btn" data-action="speak" type="button" aria-label="발음 듣기">🔊</button>
            </div>
            <div class="meaning-text ${hideMeaning ? "masked" : ""}" data-role="reveal-meaning">${escapeHtml(w.meaning)}</div>
            ${
              w.confusable || p.note
                ? `<div class="note-chips ${hideMeaning ? "hidden" : ""}" data-role="note-chips">
                    ${w.confusable ? `<div class="confusable-pill">⚠️ 혼동: ${escapeHtml(w.confusable)}</div>` : ""}
                    ${p.note ? `<div class="personal-note-pill">📝 메모: ${escapeHtml(p.note)}</div>` : ""}
                  </div>`
                : ""
            }
          </div>
          <div class="word-actions-col">
            <button class="act-pill ${p.mastered ? "active-master" : ""}" data-action="master" type="button">${p.mastered ? "✓ 외움" : "외움"}</button>
            <button class="act-pill ${p.weak ? "active-weak" : ""}" data-action="weak" type="button">${p.weak ? "★ 체크" : "체크"}</button>
            <button class="act-pill" data-action="note" type="button">메모</button>
          </div>
        </div>
      </article>
    `;
  }

  function bindWordCardEvents(container) {
    container.querySelectorAll(".word-card").forEach((card) => {
      const id = card.dataset.id;
      const w = WORD_MAP.get(id);
      if (!w) return;

      card.querySelector('[data-role="reveal-word"]')?.addEventListener("click", (e) => {
        if (e.currentTarget.classList.contains("masked")) {
          e.currentTarget.classList.remove("masked");
        } else {
          speakWord(w.word);
        }
      });

      card.querySelector('[data-role="reveal-meaning"]')?.addEventListener("click", (e) => {
        const isNowMasked = e.currentTarget.classList.toggle("masked");
        card.querySelector('[data-role="note-chips"]')?.classList.toggle("hidden", isNowMasked);
      });

      card.querySelector('[data-action="speak"]')?.addEventListener("click", () => {
        speakWord(w.word);
      });

      card.querySelector('[data-action="master"]')?.addEventListener("click", () => {
        updateWordProg(id, (prev) => ({
          ...prev,
          mastered: !prev.mastered,
          weak: !prev.mastered ? false : prev.weak,
        }));
        refreshActiveViewPreservingScroll();
      });

      card.querySelector('[data-action="weak"]')?.addEventListener("click", () => {
        updateWordProg(id, (prev) => {
          const nextWeak = !prev.weak;
          return {
            ...prev,
            weak: nextWeak,
            mastered: nextWeak ? false : prev.mastered,
            checks: nextWeak ? prev.checks + 1 : prev.checks,
            lastCheck: nextWeak ? todayStr() : prev.lastCheck,
          };
        });
        refreshActiveViewPreservingScroll();
      });

      card.querySelector('[data-action="note"]')?.addEventListener("click", () => {
        openNoteModal(id);
      });
    });
  }

  function refreshActiveViewPreservingScroll() {
    const y = window.scrollY;
    if (state.activeTab === "viewList") {
      renderListView();
    } else if (state.activeTab === "viewHome") {
      handleGlobalSearch(document.getElementById("globalSearchInput").value);
    }
    window.scrollTo(0, y);
  }

  function startListAutoPlay() {
    if (autoPlayActive) {
      stopAutoPlay();
      return;
    }
    const list = getFilteredListWords();
    if (!list.length) {
      showToast("재생할 단어가 없습니다.");
      return;
    }
    autoPlayQueue = list;
    autoPlayIndex = 0;
    autoPlayActive = true;
    document.getElementById("btnAutoPlayStatus").classList.remove("hidden");
    document.getElementById("btnListAutoSpeak").textContent = "⏹️ 재생 중지";
    playNextWordInQueue();
  }

  function playNextWordInQueue() {
    if (!autoPlayActive || autoPlayIndex >= autoPlayQueue.length) {
      stopAutoPlay();
      showToast("연속 듣기가 완료되었습니다.");
      return;
    }
    const w = autoPlayQueue[autoPlayIndex];
    document.querySelectorAll(".word-card.is-speaking").forEach((el) => el.classList.remove("is-speaking"));
    const card = document.querySelector(`.word-card[data-id="${CSS.escape(w.id)}"]`);
    if (card) {
      card.classList.add("is-speaking");
      card.scrollIntoView({ behavior: "smooth", block: "center" });
    }
    speakWord(w.word, () => {
      if (!autoPlayActive) return;
      autoPlayIndex++;
      autoPlayTimer = setTimeout(playNextWordInQueue, 900);
    });
  }

  // ---------- Day Picker Modal ----------
  function openDayPicker() {
    const grid = document.getElementById("dayGridContainer");
    grid.innerHTML = Array.from({ length: 30 }, (_, i) => {
      const d = i + 1;
      const subset = WORDS.filter((w) => w.course === state.course && w.day === d);
      const done = subset.filter((w) => state.progress[w.id]?.mastered).length;
      return `
        <button class="day-grid-btn ${d === state.day ? "active" : ""}" data-day="${d}" type="button">
          <span>Day ${d}</span>
          <small>${done}/${subset.length}</small>
        </button>
      `;
    }).join("");
    grid.querySelectorAll(".day-grid-btn").forEach((b) => {
      b.addEventListener("click", () => {
        state.day = Number(b.dataset.day);
        saveState();
        closeModal("dayPickerModal");
        renderListView();
      });
    });
    openModal("dayPickerModal");
  }

  // ---------- Note Modal ----------
  function openNoteModal(wordId) {
    const w = WORD_MAP.get(wordId);
    if (!w) return;
    editingNoteWordId = wordId;
    const p = getWordProg(wordId);

    document.getElementById("noteModalWord").textContent = w.word;
    document.getElementById("noteModalMeaning").textContent = w.meaning;
    const confEl = document.getElementById("noteModalConfusable");
    if (w.confusable) {
      confEl.textContent = `⚠️ 기존 혼동 어휘 메모: ${w.confusable}`;
      confEl.classList.remove("hidden");
    } else {
      confEl.classList.add("hidden");
    }
    document.getElementById("noteModalInput").value = p.note || "";
    openModal("noteModal");
  }

  function saveNoteModal(clear = false) {
    if (!editingNoteWordId) return;
    const val = clear ? "" : document.getElementById("noteModalInput").value.trim();
    updateWordProg(editingNoteWordId, (prev) => ({ ...prev, note: val }));
    closeModal("noteModal");
    showToast(clear ? "메모를 지웠습니다." : "메모가 저장되었습니다.");
    refreshActiveViewPreservingScroll();
    if (state.activeTab === "viewFlashcard") renderFlashcard();
  }

  // ---------- Flashcard View ----------
  function syncFlashcardSelectors() {
    const cSel = document.getElementById("fcCourseSelect");
    cSel.innerHTML = COURSES.map(
      (c) => `<option value="${escapeHtml(c.id)}">${escapeHtml(c.name)}</option>`
    ).join("");
    cSel.value = state.course;

    const dSel = document.getElementById("fcDaySelect");
    dSel.innerHTML =
      `<option value="0">전체 Day</option>` +
      Array.from({ length: 30 }, (_, i) => `<option value="${i + 1}">Day ${i + 1}</option>`).join("");
    dSel.value = String(state.day);
  }

  function buildFlashcardDeck() {
    const course = document.getElementById("fcCourseSelect").value;
    const dayVal = Number(document.getElementById("fcDaySelect").value);
    const scope = document.getElementById("fcScopeSelect").value;

    let pool = WORDS.filter((w) => w.course === course && (dayVal === 0 || w.day === dayVal));
    if (scope === "unmastered") {
      const unmastered = pool.filter((w) => !state.progress[w.id]?.mastered);
      pool = unmastered.length ? unmastered : pool;
    } else if (scope === "weak") {
      pool = pool.filter((w) => state.progress[w.id]?.weak);
    }

    fcDeck = [...pool];
    fcIndex = 0;
    fcFlipped = false;
    fcKnownCount = 0;
    fcReviewCount = 0;
    renderFlashcard();
  }

  function renderFlashcard() {
    const stage = document.getElementById("fcStage");
    const total = fcDeck.length;
    const done = Math.min(fcIndex, total);
    document.getElementById("fcCounterText").textContent = `${total ? Math.min(fcIndex + 1, total) : 0} / ${total}`;
    document.getElementById("fcSessionStats").textContent = `외움 ${fcKnownCount} · 복습 ${fcReviewCount}`;
    document.getElementById("fcProgressFill").style.width = `${total ? Math.round((done / total) * 100) : 0}%`;

    if (!total) {
      stage.innerHTML = `<div class="empty-state">조건에 해당하는 단어가 없습니다.<br/><small>상단 필터를 바꿔 보세요.</small></div>`;
      return;
    }

    if (fcIndex >= total) {
      stage.innerHTML = `
        <div class="flashcard" style="text-align:center; justify-content:center; gap:14px;">
          <div style="font-size:40px;">🎉</div>
          <h3 style="margin:0;">카드 학습 완료!</h3>
          <p style="margin:0; color:var(--text-sub);">외움 ${fcKnownCount}개 · 다시 복습 ${fcReviewCount}개</p>
          <button id="btnFcRestart" class="btn btn-primary" type="button">처음부터 다시 돌리기</button>
        </div>
      `;
      document.getElementById("btnFcRestart").addEventListener("click", buildFlashcardDeck);
      return;
    }

    const w = fcDeck[fcIndex];
    const p = getWordProg(w.id);

    stage.innerHTML = `
      <div id="activeFlashcard" class="flashcard">
        <div class="fc-card-top">
          <span class="badge badge-part">Day ${w.day}${w.part !== "Core" ? ` · ${escapeHtml(w.part)}` : ""}</span>
          <span class="badge">${p.checks ? `체크 ${p.checks}회` : "새 카드"}</span>
        </div>
        <div class="fc-card-center">
          <h2 class="fc-word">${escapeHtml(w.word)}</h2>
          ${w.pronHint ? `<span class="fc-pron">${escapeHtml(w.pronHint)}</span>` : ""}
          ${
            fcFlipped
              ? `<div class="fc-answer-area">
                  <div class="fc-meaning">${escapeHtml(w.meaning)}</div>
                  ${w.confusable ? `<div class="fc-extra-note">⚠️ 혼동: ${escapeHtml(w.confusable)}</div>` : ""}
                  ${p.note ? `<div class="personal-note-pill" style="margin-top:8px;">📝 ${escapeHtml(p.note)}</div>` : ""}
                </div>`
              : `<p class="fc-tap-hint">카드를 터치해서 뜻 확인</p>`
          }
        </div>
        <div style="text-align:center; font-size:11px; color:var(--text-muted);">
          ← 왼쪽 스와이프: 복습 &nbsp;|&nbsp; 오른쪽 스와이프: 외움 →
        </div>
      </div>
    `;

    const card = document.getElementById("activeFlashcard");
    attachSwipeAndTap(card);
    if (state.settings.autoSpeak && !fcFlipped) {
      speakWord(w.word);
    }
  }

  function attachSwipeAndTap(card) {
    let startX = 0;
    let dx = 0;
    let dragging = false;

    card.addEventListener("pointerdown", (e) => {
      startX = e.clientX;
      dx = 0;
      dragging = true;
      card.style.transition = "none";
    });

    card.addEventListener("pointermove", (e) => {
      if (!dragging) return;
      dx = e.clientX - startX;
      if (Math.abs(dx) > 8) {
        card.style.transform = `translateX(${dx}px) rotate(${dx * 0.03}deg)`;
      }
    });

    const endDrag = () => {
      if (!dragging) return;
      dragging = false;
      card.style.transition = "transform 0.18s ease";
      if (dx > 85) {
        gradeFlashcard(true);
      } else if (dx < -85) {
        gradeFlashcard(false);
      } else {
        card.style.transform = "";
        if (Math.abs(dx) < 10) {
          fcFlipped = !fcFlipped;
          renderFlashcard();
        }
      }
    };

    card.addEventListener("pointerup", endDrag);
    card.addEventListener("pointercancel", endDrag);
  }

  function gradeFlashcard(known) {
    if (fcIndex >= fcDeck.length) return;
    const w = fcDeck[fcIndex];
    if (known) {
      fcKnownCount++;
      updateWordProg(w.id, (prev) => ({ ...prev, mastered: true, weak: false }));
    } else {
      fcReviewCount++;
      updateWordProg(w.id, (prev) => ({
        ...prev,
        mastered: false,
        weak: true,
        checks: prev.checks + 1,
        lastCheck: todayStr(),
      }));
    }
    fcIndex++;
    fcFlipped = false;
    renderFlashcard();
  }

  // ---------- Quiz View ----------
  function syncQuizSelectors() {
    const cSel = document.getElementById("quizCourseSelect");
    cSel.innerHTML =
      `<option value="ALL">전체 코스 (4,108단어)</option>` +
      COURSES.map((c) => `<option value="${escapeHtml(c.id)}">${escapeHtml(c.name)}</option>`).join("");
    cSel.value = state.course;

    const dSel = document.getElementById("quizDaySelect");
    dSel.innerHTML =
      `<option value="0">전체 Day (1~30)</option>` +
      Array.from({ length: 30 }, (_, i) => `<option value="${i + 1}">Day ${i + 1}</option>`).join("");
    dSel.value = String(state.day);

    document.querySelectorAll(".quiz-mode-card").forEach((b) => {
      b.classList.toggle("active", b.dataset.qmode === state.quizMode);
    });
  }

  function shuffle(arr) {
    const copy = [...arr];
    for (let i = copy.length - 1; i > 0; i--) {
      const j = Math.floor(Math.random() * (i + 1));
      [copy[i], copy[j]] = [copy[j], copy[i]];
    }
    return copy;
  }

  function startQuizWithPool(customPool, modeOverride) {
    const mode = modeOverride || state.quizMode;
    if (!customPool.length) {
      showToast("출제할 단어가 없습니다. 범위를 확인해 주세요.");
      return;
    }

    const countLimit = Number(document.getElementById("quizCountSelect").value) || 20;
    const questions = shuffle(customPool).slice(0, Math.min(countLimit, customPool.length));

    quizSession = {
      mode,
      questions,
      index: 0,
      correct: 0,
      wrongItems: [],
      answered: false,
    };

    document.getElementById("quizSetupPanel").classList.add("hidden");
    document.getElementById("quizResultPanel").classList.add("hidden");
    document.getElementById("quizPlayPanel").classList.remove("hidden");
    renderQuizQuestion();
  }

  function startQuizFromSetup() {
    const course = document.getElementById("quizCourseSelect").value;
    const dayVal = Number(document.getElementById("quizDaySelect").value);
    const scope = document.getElementById("quizScopeSelect").value;

    let pool = WORDS.filter((w) => (course === "ALL" || w.course === course) && (dayVal === 0 || w.day === dayVal));
    if (scope === "unmastered") {
      pool = pool.filter((w) => !state.progress[w.id]?.mastered);
    } else if (scope === "weak") {
      pool = pool.filter((w) => state.progress[w.id]?.weak);
    }
    startQuizWithPool(pool, state.quizMode);
  }

  function pickDistractors(target) {
    const sameCourse = WORDS.filter((w) => w.course === target.course && w.id !== target.id && w.meaning !== target.meaning);
    const pool = sameCourse.length >= 3 ? sameCourse : WORDS.filter((w) => w.id !== target.id);
    return shuffle(pool).slice(0, 3);
  }

  function renderQuizQuestion() {
    const panel = document.getElementById("quizPlayPanel");
    if (!quizSession || quizSession.index >= quizSession.questions.length) {
      renderQuizResult();
      return;
    }

    const qWord = quizSession.questions[quizSession.index];
    const total = quizSession.questions.length;
    const mode = quizSession.mode;
    quizSession.answered = false;

    const promptHtml =
      mode === "en2ko"
        ? `<div class="quiz-prompt-word">${escapeHtml(qWord.word)}</div>
           <div style="text-align:center;"><button id="btnQuizSpeak" class="act-pill" type="button">🔊 발음 듣기</button></div>`
        : mode === "listen"
        ? `<div class="quiz-prompt-word">🎧 발음을 듣고 뜻을 고르세요</div>
           <div style="text-align:center;"><button id="btnQuizSpeak" class="btn btn-soft" type="button">🔊 다시 듣기</button></div>`
        : `<div class="quiz-prompt-word" style="font-size:19px;">${escapeHtml(qWord.meaning)}</div>`;

    let bodyHtml = "";
    if (mode === "spelling") {
      bodyHtml = `
        <form id="spellingForm" class="spelling-form">
          <input id="spellingInput" type="text" placeholder="영단어 철자 입력..." autocomplete="off" autocapitalize="none" spellcheck="false" />
          <button class="btn btn-primary" type="submit">확인</button>
        </form>
      `;
    } else {
      const options = shuffle([qWord, ...pickDistractors(qWord)]);
      bodyHtml = `
        <div class="quiz-options">
          ${options
            .map((opt) => {
              const label = mode === "ko2en" ? opt.word : opt.meaning;
              return `<button class="quiz-option-btn" data-opt-id="${escapeHtml(opt.id)}" type="button">${escapeHtml(label)}</button>`;
            })
            .join("")}
        </div>
      `;
    }

    panel.innerHTML = `
      <div class="quiz-question-card">
        <div class="fc-progress-meta">
          <span>문제 ${quizSession.index + 1} / ${total}</span>
          <span>정답 ${quizSession.correct}</span>
        </div>
        <div class="fc-progress-track" style="margin-bottom:8px;">
          <div class="fc-progress-fill" style="width:${Math.round((quizSession.index / total) * 100)}%"></div>
        </div>
        <div style="display:flex; justify-content:space-between; align-items:center;">
          <span class="badge badge-part">Day ${qWord.day}${qWord.part !== "Core" ? ` · ${escapeHtml(qWord.part)}` : ""}</span>
          <button id="btnQuitQuiz" class="act-pill" type="button">그만하기</button>
        </div>
        ${promptHtml}
        ${bodyHtml}
        <div id="quizFeedbackArea"></div>
      </div>
    `;

    document.getElementById("btnQuitQuiz").addEventListener("click", resetQuizToSetup);
    const speakBtn = document.getElementById("btnQuizSpeak");
    if (speakBtn) speakBtn.addEventListener("click", () => speakWord(qWord.word));
    if (mode === "listen") speakWord(qWord.word);

    if (mode === "spelling") {
      const input = document.getElementById("spellingInput");
      input.focus();
      document.getElementById("spellingForm").addEventListener("submit", (e) => {
        e.preventDefault();
        if (quizSession.answered) return;
        const normalizedUser = input.value.trim().toLowerCase().replace(/\s+/g, " ");
        const normalizedAns = qWord.word.replace(/\(=.*?\)/g, "").trim().toLowerCase().replace(/\s+/g, " ");
        const isOk = normalizedUser === normalizedAns || normalizedUser === qWord.word.trim().toLowerCase();
        finalizeQuestionAnswer(qWord, isOk);
      });
    } else {
      panel.querySelectorAll(".quiz-option-btn").forEach((btn) => {
        btn.addEventListener("click", () => {
          if (quizSession.answered) return;
          const isOk = btn.dataset.optId === qWord.id;
          panel.querySelectorAll(".quiz-option-btn").forEach((ob) => {
            if (ob.dataset.optId === qWord.id) ob.classList.add("correct");
            else if (ob === btn && !isOk) ob.classList.add("wrong");
          });
          finalizeQuestionAnswer(qWord, isOk);
        });
      });
    }
  }

  function finalizeQuestionAnswer(qWord, isOk) {
    quizSession.answered = true;
    if (isOk) {
      quizSession.correct++;
      updateWordProg(qWord.id, (prev) => ({ ...prev }));
    } else {
      quizSession.wrongItems.push(qWord);
      updateWordProg(qWord.id, (prev) => ({
        ...prev,
        mastered: false,
        weak: true,
        checks: prev.checks + 1,
        lastCheck: todayStr(),
      }));
    }

    const fb = document.getElementById("quizFeedbackArea");
    fb.innerHTML = `
      <div class="quiz-feedback-box" style="background:${isOk ? "var(--success-soft)" : "var(--danger-soft)"}; color:${isOk ? "var(--success)" : "var(--danger)"};">
        <strong>${isOk ? "정답입니다! 👏" : `오답! 정답: ${escapeHtml(qWord.word)}`}</strong><br/>
        <span style="color:var(--text);">${escapeHtml(qWord.meaning)}</span>
        ${qWord.confusable ? `<br/><span style="color:var(--warn);">⚠️ 혼동: ${escapeHtml(qWord.confusable)}</span>` : ""}
      </div>
      <button id="btnNextQuestion" class="btn btn-primary btn-full" style="margin-top:10px;" type="button">
        ${quizSession.index + 1 >= quizSession.questions.length ? "결과 보기" : "다음 문제 →"}
      </button>
    `;
    document.getElementById("btnNextQuestion").addEventListener("click", () => {
      quizSession.index++;
      renderQuizQuestion();
    });
  }

  function renderQuizResult() {
    document.getElementById("quizPlayPanel").classList.add("hidden");
    const resPanel = document.getElementById("quizResultPanel");
    resPanel.classList.remove("hidden");

    const total = quizSession.questions.length;
    const scorePct = total ? Math.round((quizSession.correct / total) * 100) : 0;
    const wrong = quizSession.wrongItems;

    resPanel.innerHTML = `
      <div class="card-block">
        <div style="text-align:center; padding:8px 0 14px;">
          <div style="font-size:38px;">${scorePct >= 80 ? "🏆" : "💪"}</div>
          <h2 style="margin:6px 0 4px;">${quizSession.correct} / ${total} (${scorePct}%)</h2>
          <p style="margin:0; font-size:13px; color:var(--text-muted);">틀린 단어 ${wrong.length}개는 자동으로 '체크/오답'에 저장되었습니다.</p>
        </div>
        ${
          wrong.length
            ? `<div style="display:flex; flex-direction:column; gap:8px; margin-bottom:14px;">
                ${wrong
                  .map(
                    (w) => `
                  <div style="padding:10px 12px; border-radius:12px; background:var(--bg); border:1px solid var(--border);">
                    <div style="display:flex; justify-content:space-between; align-items:center;">
                      <strong>${escapeHtml(w.word)}</strong>
                      <button class="act-pill" data-speak="${escapeHtml(w.word)}" type="button">🔊</button>
                    </div>
                    <div style="font-size:13px; color:var(--text-sub); margin-top:4px;">${escapeHtml(w.meaning)}</div>
                  </div>
                `
                  )
                  .join("")}
              </div>
              <button id="btnRetryWrong" class="btn btn-primary btn-full" style="margin-bottom:8px;" type="button">오답만 다시 풀기 (${wrong.length}개)</button>`
            : ""
        }
        <button id="btnBackQuizSetup" class="btn btn-soft btn-full" type="button">새 퀴즈 설정으로</button>
      </div>
    `;

    resPanel.querySelectorAll("[data-speak]").forEach((b) => {
      b.addEventListener("click", () => speakWord(b.dataset.speak));
    });
    document.getElementById("btnRetryWrong")?.addEventListener("click", () => {
      startQuizWithPool(wrong, quizSession.mode);
    });
    document.getElementById("btnBackQuizSetup").addEventListener("click", resetQuizToSetup);
  }

  function resetQuizToSetup() {
    quizSession = null;
    document.getElementById("quizPlayPanel").classList.add("hidden");
    document.getElementById("quizResultPanel").classList.add("hidden");
    document.getElementById("quizSetupPanel").classList.remove("hidden");
  }

  // ---------- Modals & Backup ----------
  function openModal(id) {
    document.getElementById(id).classList.remove("hidden");
  }

  function closeModal(id) {
    if (id === "radioModal") {
      stopRadioMode(false);
    }
    document.getElementById(id).classList.add("hidden");
  }

  // ---------- Driving / Radio Mode ----------
  function pickSpeechVoice(lang) {
    if (!("speechSynthesis" in window)) return null;
    const voices = window.speechSynthesis.getVoices() || [];
    const target = lang.toLowerCase();
    return (
      voices.find((v) => (v.lang || "").toLowerCase().replace("_", "-") === target) ||
      voices.find((v) => (v.lang || "").toLowerCase().startsWith(target.slice(0, 2))) ||
      null
    );
  }

  function cleanKoreanForSpeech(meaning) {
    return String(meaning || "")
      .replace(/\[[^\]]*\]/g, " ")
      .replace(/\([^)]*\)/g, " ")
      .replace(/[~·]/g, " ")
      .replace(/[;/]/g, ", ")
      .replace(/\s+/g, " ")
      .trim();
  }

  function formatDurationMMSS(sec) {
    const s = Math.max(0, Math.floor(sec));
    const mm = String(Math.floor(s / 60)).padStart(2, "0");
    const ss = String(s % 60).padStart(2, "0");
    return `${mm}:${ss}`;
  }

  async function requestRadioWakeLock() {
    const wakeEl = document.getElementById("radioWakeStatus");
    if (!("wakeLock" in navigator)) {
      if (wakeEl) wakeEl.textContent = "💡 자동 연속 재생 중 · 기기 화면 자동 꺼짐 설정을 확인하세요";
      return;
    }
    try {
      if (!radioRuntime.wakeLock) {
        radioRuntime.wakeLock = await navigator.wakeLock.request("screen");
        radioRuntime.wakeLock.addEventListener("release", () => {
          radioRuntime.wakeLock = null;
        });
      }
      if (wakeEl) wakeEl.textContent = "🔆 화면 꺼짐 방지 작동 중 · 운전 중 스크립트 확인 가능";
    } catch {
      if (wakeEl) wakeEl.textContent = "💡 연속 재생 중 (브라우저 절전 정책에 따라 화면이 꺼질 수 있음)";
    }
  }

  function releaseRadioWakeLock() {
    if (radioRuntime.wakeLock) {
      radioRuntime.wakeLock.release().catch(() => {});
      radioRuntime.wakeLock = null;
    }
  }

  function getRadioPool() {
    const r = state.radio;
    let pool = WORDS.filter((w) => {
      if (r.course !== "ALL" && w.course !== r.course) return false;
      if (r.scope === "current_day" && w.day !== state.day) return false;
      const p = getWordProg(w.id);
      if (r.scope === "unmastered" && p.mastered) return false;
      if (r.scope === "weak" && !p.weak) return false;
      return true;
    });
    if (r.order === "shuffle") pool = shuffle(pool);
    return pool;
  }

  function syncRadioControls() {
    const cSel = document.getElementById("radioCourseSelect");
    cSel.innerHTML = [
      `<option value="ALL">전체 코스 (${WORDS.length.toLocaleString()})</option>`,
      ...COURSES.map((c) => `<option value="${escapeHtml(c.id)}">${escapeHtml(c.name)}</option>`),
    ].join("");
    cSel.value = state.radio.course;

    document.getElementById("radioDaySelect").value = state.radio.scope;
    document.getElementById("radioStyleSelect").value = state.radio.style;
    document.getElementById("radioGapSelect").value = String(state.radio.gapMs);
    document.getElementById("radioOrderSelect").value = state.radio.order;
    document.getElementById("btnRadioSpeedQuick").textContent = `${state.settings.rate}x`;

    document.querySelectorAll("#radioDurationGroup .dur-chip").forEach((b) => {
      b.classList.toggle("active", Number(b.dataset.mins) === Number(state.radio.minutes));
    });

    const setupPanel = document.getElementById("radioSetupPanel");
    setupPanel.classList.toggle("hidden", radioRuntime.setupCollapsed);
    document.getElementById("btnRadioToggleSetup").textContent = radioRuntime.setupCollapsed ? "설정 펴기" : "설정 접기";
  }

  function updateRadioStatusDisplay() {
    const badge = document.getElementById("radioBadgeStatus");
    const timerEl = document.getElementById("radioTimerText");
    const progEl = document.getElementById("radioProgressText");
    const playBtn = document.getElementById("btnRadioPlayPause");

    if (radioRuntime.active) {
      badge.textContent = "🔊 재생 중";
      playBtn.textContent = "⏸ 일시정지";
    } else if (radioRuntime.paused) {
      badge.textContent = "⏸ 일시정지";
      playBtn.textContent = "▶ 이어서";
    } else {
      badge.textContent = "대기 중";
      playBtn.textContent = "▶ 시작";
    }

    if (Number(state.radio.minutes) > 0) {
      const shownSec = radioRuntime.active || radioRuntime.paused ? radioRuntime.remainingSec : Number(state.radio.minutes) * 60;
      timerEl.textContent = `⏱ ${formatDurationMMSS(shownSec)}`;
    } else {
      timerEl.textContent = `⏱ 무제한 · ${radioRuntime.spokenCount}단어`;
    }

    const total = radioRuntime.queue.length;
    progEl.textContent = total ? `${Math.min(radioRuntime.idx + 1, total)} / ${total}` : "0 / 0";
  }

  function renderRadioWordCard(highlightRole = null) {
    const metaEl = document.getElementById("radioWordMeta");
    const enEl = document.getElementById("radioWordEn");
    const pronEl = document.getElementById("radioWordPron");
    const koEl = document.getElementById("radioWordKo");
    const noteEl = document.getElementById("radioWordNote");
    const weakBtn = document.getElementById("btnRadioWeak");
    const masterBtn = document.getElementById("btnRadioMaster");

    enEl.classList.toggle("is-speaking-active", highlightRole === "en");
    koEl.classList.toggle("is-speaking-active", highlightRole === "ko");

    const w = radioRuntime.queue[radioRuntime.idx];
    if (!w) {
      metaEl.textContent = "선택한 조건의 단어가 없습니다";
      enEl.textContent = "Ready";
      pronEl.classList.add("hidden");
      koEl.textContent = "상단 범위나 코스를 변경해 주세요";
      noteEl.classList.add("hidden");
      weakBtn.textContent = "☆ 취약 체크";
      masterBtn.textContent = "✓ 외움 처리";
      return;
    }

    const cObj = COURSES.find((c) => c.id === w.course);
    const p = getWordProg(w.id);
    metaEl.textContent = `${cObj ? cObj.name : ""} · Day ${w.day}${w.part && w.part !== "Core" ? ` · ${w.part}` : ""}`;
    enEl.textContent = w.word;
    if (w.pronHint) {
      pronEl.textContent = `발음: ${w.pronHint}`;
      pronEl.classList.remove("hidden");
    } else {
      pronEl.classList.add("hidden");
    }
    koEl.textContent = w.meaning;

    const noteParts = [];
    if (w.confusable) noteParts.push(`⚠️ 혼동: ${w.confusable}`);
    if (p.note) noteParts.push(`📝 메모: ${p.note}`);
    if (noteParts.length) {
      noteEl.textContent = noteParts.join(" / ");
      noteEl.classList.remove("hidden");
    } else {
      noteEl.classList.add("hidden");
    }

    weakBtn.textContent = p.weak ? "★ 취약 해제" : "☆ 취약 체크";
    masterBtn.textContent = p.mastered ? "✓ 외움 완료" : "✓ 외움 처리";
  }

  function clearRadioTimers() {
    clearTimeout(radioRuntime.stepTimer);
    clearTimeout(radioRuntime.watchdogTimer);
    clearInterval(radioRuntime.clockTimer);
    radioRuntime.stepTimer = null;
    radioRuntime.watchdogTimer = null;
    radioRuntime.clockTimer = null;
  }

  function stopRadioMode(showMsg = false) {
    radioRuntime.runToken++;
    radioRuntime.active = false;
    radioRuntime.paused = false;
    clearRadioTimers();
    if ("speechSynthesis" in window) window.speechSynthesis.cancel();
    releaseRadioWakeLock();
    renderRadioWordCard(null);
    updateRadioStatusDisplay();
    if (showMsg) showToast(typeof showMsg === "string" ? showMsg : "라디오 학습을 종료했습니다.");
  }

  function pauseRadioMode() {
    radioRuntime.runToken++;
    radioRuntime.active = false;
    radioRuntime.paused = true;
    clearRadioTimers();
    if ("speechSynthesis" in window) window.speechSynthesis.cancel();
    releaseRadioWakeLock();
    renderRadioWordCard(null);
    updateRadioStatusDisplay();
  }

  function speakRadioUtterance(text, lang, rate, token, onDone) {
    if (!radioRuntime.active || token !== radioRuntime.runToken) return;
    if (!("speechSynthesis" in window) || !text) {
      onDone();
      return;
    }
    window.speechSynthesis.cancel();
    const utter = new SpeechSynthesisUtterance(text);
    utter.lang = lang;
    utter.rate = rate;
    const v = pickSpeechVoice(lang);
    if (v) utter.voice = v;

    let finished = false;
    const finish = () => {
      if (finished) return;
      finished = true;
      clearTimeout(radioRuntime.watchdogTimer);
      if (radioRuntime.active && token === radioRuntime.runToken) {
        onDone();
      }
    };

    utter.onend = finish;
    utter.onerror = finish;
    const maxWait = Math.max(10000, text.length * 220);
    radioRuntime.watchdogTimer = setTimeout(finish, maxWait);
    window.speechSynthesis.speak(utter);
  }

  function runRadioStep(token) {
    if (!radioRuntime.active || token !== radioRuntime.runToken) return;
    if (!radioRuntime.queue.length) {
      stopRadioMode("재생할 단어가 없습니다.");
      return;
    }

    if (radioRuntime.idx >= radioRuntime.queue.length) {
      if (state.radio.order === "shuffle") radioRuntime.queue = shuffle(radioRuntime.queue);
      radioRuntime.idx = 0;
      showToast("1회독 완료! 처음부터 이어서 재생합니다.");
    }

    const w = radioRuntime.queue[radioRuntime.idx];
    const cleanEn = w.word.replace(/\(=.*?\)/g, "").replace(/\s+/g, " ").trim();
    const cleanKo = cleanKoreanForSpeech(w.meaning);
    const enLang = state.settings.accent || "en-US";
    const enRate = Number(state.settings.rate) || 1;
    const koRate = Math.min(1.15, Math.max(0.9, enRate));
    const style = state.radio.style;
    const gapMs = Number(state.radio.gapMs) || 2500;

    updateRadioStatusDisplay();

    const finishWord = () => {
      if (!radioRuntime.active || token !== radioRuntime.runToken) return;
      radioRuntime.spokenCount++;
      renderRadioWordCard(null);
      radioRuntime.stepTimer = setTimeout(() => {
        if (!radioRuntime.active || token !== radioRuntime.runToken) return;
        radioRuntime.idx++;
        runRadioStep(token);
      }, gapMs);
    };

    const speakKoStep = () => {
      if (!radioRuntime.active || token !== radioRuntime.runToken) return;
      if (style === "en_only" || !cleanKo) {
        finishWord();
        return;
      }
      renderRadioWordCard("ko");
      speakRadioUtterance(cleanKo, "ko-KR", koRate, token, finishWord);
    };

    renderRadioWordCard("en");
    speakRadioUtterance(cleanEn, enLang, enRate, token, () => {
      if (!radioRuntime.active || token !== radioRuntime.runToken) return;
      if (style === "en2_ko") {
        radioRuntime.stepTimer = setTimeout(() => {
          speakRadioUtterance(cleanEn, enLang, enRate, token, () => {
            radioRuntime.stepTimer = setTimeout(speakKoStep, 600);
          });
        }, 450);
      } else if (style === "en_wait_ko") {
        radioRuntime.stepTimer = setTimeout(speakKoStep, 1500);
      } else {
        finishWord();
      }
    });
  }

  function startOrResumeRadioMode() {
    if (radioRuntime.active) {
      pauseRadioMode();
      return;
    }

    if (!radioRuntime.paused || !radioRuntime.queue.length) {
      radioRuntime.queue = getRadioPool();
      if (!radioRuntime.queue.length) {
        showToast("선택한 조건에 맞는 단어가 없습니다.");
        renderRadioWordCard(null);
        return;
      }
      radioRuntime.idx = 0;
      radioRuntime.spokenCount = 0;
      radioRuntime.remainingSec = (Number(state.radio.minutes) || 0) * 60;
    }

    radioRuntime.active = true;
    radioRuntime.paused = false;
    radioRuntime.runToken++;
    const token = radioRuntime.runToken;

    clearRadioTimers();
    requestRadioWakeLock();

    if (Number(state.radio.minutes) > 0) {
      radioRuntime.clockTimer = setInterval(() => {
        if (!radioRuntime.active) return;
        radioRuntime.remainingSec--;
        updateRadioStatusDisplay();
        if (radioRuntime.remainingSec <= 0) {
          stopRadioMode("설정한 라디오 학습 시간이 종료되었습니다! 👏");
        }
      }, 1000);
    }

    updateRadioStatusDisplay();
    runRadioStep(token);
  }

  function stepRadioWord(delta) {
    if (!radioRuntime.queue.length) {
      radioRuntime.queue = getRadioPool();
    }
    if (!radioRuntime.queue.length) return;
    radioRuntime.idx = (radioRuntime.idx + delta + radioRuntime.queue.length) % radioRuntime.queue.length;
    if (radioRuntime.active) {
      radioRuntime.runToken++;
      clearTimeout(radioRuntime.stepTimer);
      clearTimeout(radioRuntime.watchdogTimer);
      if ("speechSynthesis" in window) window.speechSynthesis.cancel();
      runRadioStep(radioRuntime.runToken);
    } else {
      renderRadioWordCard(null);
      updateRadioStatusDisplay();
    }
  }

  function openRadioModal(defaultScope = null) {
    stopAutoPlay();
    if (defaultScope) {
      state.radio.scope = defaultScope;
      saveState();
    }
    radioRuntime.queue = getRadioPool();
    radioRuntime.idx = 0;
    radioRuntime.active = false;
    radioRuntime.paused = false;
    radioRuntime.setupCollapsed = false;
    syncRadioControls();
    renderRadioWordCard(null);
    updateRadioStatusDisplay();
    openModal("radioModal");
  }

  function exportBackup() {
    const payload = {
      exportedAt: new Date().toISOString(),
      app: "toeic-voca-pwa",
      version: 1,
      state,
    };
    const blob = new Blob([JSON.stringify(payload, null, 2)], { type: "application/json" });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = `toeic-voca-backup-${todayStr()}.json`;
    a.click();
    URL.revokeObjectURL(url);
    showToast("백업 파일을 저장했습니다.");
  }

  function importBackup(file) {
    const reader = new FileReader();
    reader.onload = () => {
      try {
        const parsed = JSON.parse(String(reader.result));
        if (!parsed || !parsed.state || !parsed.state.progress) {
          throw new Error("Invalid backup");
        }
        state = {
          ...structuredClone(DEFAULT_STATE),
          ...parsed.state,
          settings: { ...DEFAULT_STATE.settings, ...(parsed.state.settings || {}) },
        };
        saveState();
        applySettings();
        switchTab(state.activeTab || "viewHome");
        closeModal("settingsModal");
        showToast("백업 데이터를 복원했습니다!");
      } catch {
        showToast("올바른 백업 파일이 아닙니다.");
      }
    };
    reader.readAsText(file);
  }

  // ---------- Event Wiring ----------
  function init() {
    applySettings();

    // Bottom navigation
    document.querySelectorAll(".nav-item").forEach((btn) => {
      btn.addEventListener("click", () => switchTab(btn.dataset.tab));
    });

    // Header actions
    document.getElementById("btnThemeToggle").addEventListener("click", () => {
      state.settings.theme = state.settings.theme === "dark" ? "light" : "dark";
      saveState();
      applySettings();
    });
    document.getElementById("btnOpenSettings").addEventListener("click", () => openModal("settingsModal"));
    document.getElementById("btnAutoPlayStatus").addEventListener("click", stopAutoPlay);
    document.getElementById("btnOpenRadioHeader").addEventListener("click", () => openRadioModal());
    document.getElementById("btnOpenRadioHome").addEventListener("click", () => openRadioModal());
    document.getElementById("btnListRadioMode").addEventListener("click", () => {
      state.radio.course = state.course;
      openRadioModal("current_day");
    });

    // Radio / Driving mode controls
    document.querySelectorAll("#radioDurationGroup .dur-chip").forEach((b) => {
      b.addEventListener("click", () => {
        state.radio.minutes = Number(b.dataset.mins);
        saveState();
        if (!radioRuntime.active && !radioRuntime.paused) {
          radioRuntime.remainingSec = state.radio.minutes * 60;
        }
        syncRadioControls();
        updateRadioStatusDisplay();
      });
    });

    const onRadioFilterChange = () => {
      state.radio.course = document.getElementById("radioCourseSelect").value;
      state.radio.scope = document.getElementById("radioDaySelect").value;
      state.radio.style = document.getElementById("radioStyleSelect").value;
      state.radio.gapMs = Number(document.getElementById("radioGapSelect").value);
      state.radio.order = document.getElementById("radioOrderSelect").value;
      saveState();
      const wasActive = radioRuntime.active;
      stopRadioMode(false);
      radioRuntime.queue = getRadioPool();
      radioRuntime.idx = 0;
      renderRadioWordCard(null);
      updateRadioStatusDisplay();
      if (wasActive && radioRuntime.queue.length) startOrResumeRadioMode();
    };
    ["radioCourseSelect", "radioDaySelect", "radioStyleSelect", "radioGapSelect", "radioOrderSelect"].forEach((id) => {
      document.getElementById(id).addEventListener("change", onRadioFilterChange);
    });

    document.getElementById("btnRadioPlayPause").addEventListener("click", startOrResumeRadioMode);
    document.getElementById("btnRadioPrev").addEventListener("click", () => stepRadioWord(-1));
    document.getElementById("btnRadioNext").addEventListener("click", () => stepRadioWord(1));
    document.getElementById("btnRadioToggleSetup").addEventListener("click", () => {
      radioRuntime.setupCollapsed = !radioRuntime.setupCollapsed;
      syncRadioControls();
    });
    document.getElementById("btnRadioSpeedQuick").addEventListener("click", () => {
      const rates = [0.75, 0.9, 1, 1.15];
      const next = rates[(rates.indexOf(Number(state.settings.rate)) + 1) % rates.length];
      state.settings.rate = next;
      saveState();
      applySettings();
      syncRadioControls();
      showToast(`음성 속도: ${next}x`);
    });
    document.getElementById("btnRadioWeak").addEventListener("click", () => {
      const w = radioRuntime.queue[radioRuntime.idx];
      if (!w) return;
      updateWordProg(w.id, (prev) => {
        const nextWeak = !prev.weak;
        return {
          ...prev,
          weak: nextWeak,
          mastered: nextWeak ? false : prev.mastered,
          checks: nextWeak ? prev.checks + 1 : prev.checks,
          lastCheck: nextWeak ? todayStr() : prev.lastCheck,
        };
      });
      renderRadioWordCard(null);
      refreshActiveViewPreservingScroll();
    });
    document.getElementById("btnRadioMaster").addEventListener("click", () => {
      const w = radioRuntime.queue[radioRuntime.idx];
      if (!w) return;
      updateWordProg(w.id, (prev) => ({
        ...prev,
        mastered: !prev.mastered,
        weak: !prev.mastered ? false : prev.weak,
      }));
      renderRadioWordCard(null);
      refreshActiveViewPreservingScroll();
    });
    document.addEventListener("visibilitychange", () => {
      if (document.visibilityState === "visible" && radioRuntime.active) {
        requestRadioWakeLock();
      }
    });

    // Home global search
    const searchInput = document.getElementById("globalSearchInput");
    searchInput.addEventListener("input", () => handleGlobalSearch(searchInput.value));
    document.getElementById("btnClearGlobalSearch").addEventListener("click", () => {
      searchInput.value = "";
      handleGlobalSearch("");
    });

    // Home quick actions
    document.getElementById("btnQuickResume").addEventListener("click", () => switchTab("viewList"));
    document.getElementById("btnQuickWeak").addEventListener("click", () => {
      state.statusFilter = "weak";
      switchTab("viewList");
    });
    document.getElementById("btnQuickFlashcard").addEventListener("click", () => switchTab("viewFlashcard"));
    document.getElementById("btnQuickQuiz20").addEventListener("click", () => {
      state.quizMode = "en2ko";
      switchTab("viewQuiz");
      const pool = WORDS.filter((w) => w.course === state.course);
      document.getElementById("quizCountSelect").value = "20";
      startQuizWithPool(pool, "en2ko");
    });
    document.getElementById("btnQuickLC").addEventListener("click", () => {
      state.quizMode = "listen";
      switchTab("viewQuiz");
      const pool = WORDS.filter((w) => w.course === state.course && w.day === state.day);
      startQuizWithPool(pool, "listen");
    });
    document.getElementById("btnQuickWeakQuiz").addEventListener("click", () => {
      const weakPool = WORDS.filter((w) => state.progress[w.id]?.weak);
      if (!weakPool.length) {
        showToast("아직 체크한 취약 단어가 없습니다.");
        return;
      }
      switchTab("viewQuiz");
      startQuizWithPool(weakPool, "en2ko");
    });

    // List filters
    document.getElementById("btnOpenDayPicker").addEventListener("click", openDayPicker);
    document.querySelectorAll(".mini-toggle").forEach((b) => {
      b.addEventListener("click", () => {
        state.hideMode = b.dataset.hide;
        saveState();
        renderListView();
      });
    });
    document.querySelectorAll(".status-chip").forEach((b) => {
      b.addEventListener("click", () => {
        state.statusFilter = b.dataset.status;
        saveState();
        renderListView();
      });
    });

    // List floating actions
    document.getElementById("btnListAutoSpeak").addEventListener("click", startListAutoPlay);
    document.getElementById("btnListToFlashcard").addEventListener("click", () => switchTab("viewFlashcard"));
    document.getElementById("btnListToQuiz").addEventListener("click", () => {
      switchTab("viewQuiz");
      const pool = getFilteredListWords();
      startQuizWithPool(pool.length ? pool : WORDS.filter((w) => w.course === state.course && w.day === state.day));
    });

    // Flashcard controls
    document.getElementById("fcCourseSelect").addEventListener("change", (e) => {
      state.course = e.target.value;
      saveState();
      buildFlashcardDeck();
    });
    document.getElementById("fcDaySelect").addEventListener("change", (e) => {
      const v = Number(e.target.value);
      if (v > 0) {
        state.day = v;
        saveState();
      }
      buildFlashcardDeck();
    });
    document.getElementById("fcScopeSelect").addEventListener("change", buildFlashcardDeck);
    document.getElementById("btnFcUnknown").addEventListener("click", () => gradeFlashcard(false));
    document.getElementById("btnFcKnown").addEventListener("click", () => gradeFlashcard(true));
    document.getElementById("btnFcSpeak").addEventListener("click", () => {
      if (fcIndex < fcDeck.length) speakWord(fcDeck[fcIndex].word);
    });

    // Quiz setup
    document.querySelectorAll(".quiz-mode-card").forEach((b) => {
      b.addEventListener("click", () => {
        state.quizMode = b.dataset.qmode;
        saveState();
        document.querySelectorAll(".quiz-mode-card").forEach((x) => x.classList.toggle("active", x === b));
      });
    });
    document.getElementById("btnStartQuiz").addEventListener("click", startQuizFromSetup);

    // Modals close
    document.querySelectorAll(".modal-close").forEach((b) => {
      b.addEventListener("click", () => closeModal(b.dataset.close));
    });
    document.querySelectorAll(".modal-backdrop").forEach((bd) => {
      bd.addEventListener("click", (e) => {
        if (e.target === bd) closeModal(bd.id);
      });
    });

    // Note modal actions
    document.getElementById("btnNoteSave").addEventListener("click", () => saveNoteModal(false));
    document.getElementById("btnNoteDelete").addEventListener("click", () => saveNoteModal(true));

    // Settings controls
    document.getElementById("settingAccent").addEventListener("change", (e) => {
      state.settings.accent = e.target.value;
      saveState();
    });
    document.getElementById("settingRate").addEventListener("change", (e) => {
      state.settings.rate = Number(e.target.value);
      saveState();
    });
    document.getElementById("settingAutoSpeak").addEventListener("change", (e) => {
      state.settings.autoSpeak = e.target.checked;
      saveState();
    });
    document.getElementById("settingFontSize").addEventListener("change", (e) => {
      state.settings.fontSize = e.target.value;
      saveState();
      applySettings();
    });
    document.getElementById("btnExportBackup").addEventListener("click", exportBackup);
    document.getElementById("inputImportBackup").addEventListener("change", (e) => {
      const file = e.target.files?.[0];
      if (file) importBackup(file);
      e.target.value = "";
    });
    document.getElementById("btnResetProgress").addEventListener("click", () => {
      if (!confirm("모든 암기 체크, 오답, 개인 메모가 초기화됩니다. 계속할까요?")) return;
      state.progress = {};
      state.stats = { dailyCounts: {} };
      saveState();
      closeModal("settingsModal");
      switchTab(state.activeTab);
      showToast("학습 기록이 초기화되었습니다.");
    });

    // Service Worker (HTTPS / localhost only)
    if (
      "serviceWorker" in navigator &&
      (location.protocol === "https:" || location.hostname === "localhost" || location.hostname === "127.0.0.1")
    ) {
      navigator.serviceWorker.register("./sw.js").catch(() => {});
    }

    switchTab(state.activeTab || "viewHome");
  }

  document.addEventListener("DOMContentLoaded", init);
})();
