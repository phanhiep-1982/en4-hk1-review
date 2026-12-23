(() => {
  "use strict";

  const STATE = {
    cfg: null,
    manifest: null,
    timeline: null,
    bank: null,
    accessKey: "",
    sessionId: "EN4-" + new Date().toISOString().replace(/[-:.TZ]/g, "").slice(0, 14),
    steps: [],
    stepIdx: 0,
    stepStartTs: Date.now(),
    draftChecked: false,
    hintUsedThisStep: false,
    stepCompleted: {},
    logs: [],
    retryQueue: [], // { lock, sourceId, loopRound }
    masteredCount: 0,
    redFlags: [],
    syncMode: "local", // local | online | error
    paused: false,
    sessionSecLeft: 40 * 60,
    breakSecLeft: 120,
    breakTimerHandle: null,
    mediaRecorder: null,
    micChunks: [],
    micTimerHandle: null,
    micSec: 0,
    micBlob: null,
    micMime: "audio/webm",
    dadAudioEl: null,
    wishAudioEl: null,
    celebrated: false,
    exSubIdx: 0,
    pickedChip: null,
    videoWatched: {},
  };

  const $ = (id) => document.getElementById(id);

  // ---------- Utilities ----------
  function norm(s) {
    return String(s || "")
      .trim()
      .toLowerCase()
      .replace(/[’']/g, "'")
      .replace(/\s+/g, " ")
      .replace(/[.!?]+$/g, "");
  }

  function shuffle(arr) {
    const a = arr.slice();
    for (let i = a.length - 1; i > 0; i--) {
      const j = Math.floor(Math.random() * (i + 1));
      [a[i], a[j]] = [a[j], a[i]];
    }
    return a;
  }

  function formatMMSS(sec) {
    const s = Math.max(0, Math.floor(sec));
    const m = String(Math.floor(s / 60)).padStart(2, "0");
    const r = String(s % 60).padStart(2, "0");
    return `${m}:${r}`;
  }

  function setAvatar(name) {
    $("avatar-img").src = `assets/char/${name || "char_curious.png"}`;
  }

  function setFeedback(text, kind = "info") {
    const el = $("bottom-feedback");
    el.textContent = text || "";
    el.className = "bottom-center " + (kind === "ok" ? "fb-ok" : kind === "bad" ? "fb-bad" : "fb-info");
  }

  function setSyncUI(mode, label) {
    STATE.syncMode = mode;
    const dot = $("sync-status").querySelector(".dot");
    dot.className = "dot " + (mode === "online" ? "dot-online" : mode === "error" ? "dot-error" : "dot-local");
    $("sync-text").textContent = label || (mode === "online" ? "Đã gửi Drive" : mode === "error" ? "Lỗi gửi" : "Lưu tạm");
  }

  function saveLocal() {
    try {
      localStorage.setItem(
        "en4_hk1_session_latest",
        JSON.stringify({
          session_id: STATE.sessionId,
          updated_at: new Date().toISOString(),
          logs: STATE.logs,
          red_flags: STATE.redFlags,
          mastered_count: STATE.masteredCount,
          retry_queue: STATE.retryQueue,
        })
      );
    } catch (_) {
      // ignore storage quota errors
    }
  }

  async function logEvent(evt) {
    const record = {
      session_id: STATE.sessionId,
      access_key: STATE.accessKey,
      event_type: evt.event_type || "answer",
      stage: evt.stage || (currentStep() && currentStep().stage) || "",
      item_id: evt.item_id || (currentStep() && currentStep().id) || "",
      draft_checked: !!STATE.draftChecked,
      hint_used: !!evt.hint_used,
      think_sec: Math.max(0, Math.round((Date.now() - STATE.stepStartTs) / 1000)),
      answer_given: evt.answer_given || "",
      is_correct: typeof evt.is_correct === "boolean" ? evt.is_correct : "",
      loop_round: evt.loop_round || 0,
      needs_dad_call: !!evt.needs_dad_call,
      note: evt.note || "",
      audio_base64: evt.audio_base64 || "",
      audio_mime: evt.audio_mime || "",
      ts: new Date().toISOString(),
    };
    STATE.logs.push({ ...record, audio_base64: record.audio_base64 ? "[ATTACHED]" : "" });
    saveLocal();

    const execUrl = (STATE.cfg && STATE.cfg.storage && STATE.cfg.storage.apps_script_exec_url) || "";
    if (!execUrl || execUrl.startsWith("REPLACE_")) {
      setSyncUI("local", "Lưu tạm");
      return;
    }

    try {
      const resp = await fetch(execUrl, {
        method: "POST",
        headers: { "Content-Type": "text/plain;charset=utf-8" },
        body: JSON.stringify(record),
      });
      const data = await resp.json();
      if (data && data.ok) {
        setSyncUI("online", "Đã gửi Drive");
      } else {
        setSyncUI("error", "Lưu tạm (lỗi API)");
      }
    } catch (_) {
      setSyncUI("local", "Lưu tạm (offline)");
    }
  }

  function addToRetry(lock, sourceId, loopRound = 0) {
    if (!lock) return;
    const exists = STATE.retryQueue.find((x) => x.lock === lock && x.sourceId === sourceId);
    if (!exists) {
      STATE.retryQueue.push({ lock, sourceId, loopRound });
    }
  }

  function maybeFlagHesitationOrHint(lock, sourceId, isCorrect) {
    const threshold = (STATE.cfg.session.mastery_loop && STATE.cfg.session.mastery_loop.hesitation_threshold_sec) || 25;
    const thinkSec = Math.round((Date.now() - STATE.stepStartTs) / 1000);
    if (!isCorrect || STATE.hintUsedThisStep || thinkSec > threshold) {
      addToRetry(lock, sourceId, 0);
    }
  }

  // ---------- Build Curriculum Steps ----------
  function buildSteps() {
    const clips = STATE.timeline.clips;
    const clipMap = Object.fromEntries(clips.map((c) => [c.clip_id, c]));
    const vStep = (id) => {
      const c = clipMap[id];
      return {
        id,
        type: "video",
        stage: c.stage,
        title: c.top_pill,
        avatar: c.avatar,
        draftRequired: !!(c.gate_after && c.gate_after.draft_required),
        hint: (c.gate_after && c.gate_after.hint) || "Lắng nghe kỹ từ khóa và ghi nháp trước nhé.",
        clip: c,
      };
    };

    const steps = [
      // Stage 1: V1 + drag 3 cards + 6 cards in/on/at + Mic DAD-Q1
      vStep("V1_1A"),
      vStep("V1_1B"),
      vStep("V1_2A"),
      {
        id: "PRED-V1",
        type: "drag_3_boxes",
        stage: 1,
        title: "Thả 3 thẻ vào đúng chiếc hộp",
        avatar: "char_thinking.png",
        draftRequired: true,
        lock: "in_on_at",
        hint: "Tháng dài nhất → hộp TO (in). Thứ/ngày → hộp VỪA (on). Giờ → hộp NHỎ (at).",
      },
      vStep("V1_2B"),
      vStep("V1_3"),
      {
        id: "Q-S1",
        type: "quiz_batch",
        stage: 1,
        title: "6 thẻ phân loại: in / on / at",
        avatar: "char_thinking.png",
        draftRequired: true,
        lock: "in_on_at",
        hint: "Nhìn từ đứng sau chỗ trống: tháng (in), thứ (on), giờ đồng hồ (at).",
        items: [
          { id: "S1-1", q: "My birthday is ___ August.", options: ["in", "on", "at"], answer: "in", lock: "in_on_at" },
          { id: "S1-2", q: "I have English ___ Mondays.", options: ["in", "on", "at"], answer: "on", lock: "in_on_at" },
          { id: "S1-3", q: "I get up ___ 5:45.", options: ["in", "on", "at"], answer: "at", lock: "in_on_at" },
          { id: "S1-4", q: "Is your sports day ___ May?", options: ["in", "on", "at"], answer: "in", lock: "in_on_at" },
          { id: "S1-5", q: "What do you do ___ Thursdays?", options: ["in", "on", "at"], answer: "on", lock: "in_on_at" },
          { id: "S1-6", q: "I go to school ___ 7 o'clock.", options: ["in", "on", "at"], answer: "at", lock: "in_on_at" },
        ],
      },
      {
        id: "DAD-Q1",
        type: "mic_step",
        stage: 1,
        title: "Nhịp 4: Nói nhanh với ba (Chặng 1)",
        avatar: "char_curious.png",
        draftRequired: false,
        dadId: "DAD-Q1",
        hint: "Nhấn giữ hoặc bấm Ghi âm từ 10 đến 25 giây để giải thích bằng lời của mình.",
      },

      // Stage 2: V2 + match_two_gates + V3 + singular/plural + quiz + Mic DAD-Q2
      vStep("V2_1A"),
      vStep("V2_1B"),
      vStep("V2_2A"),
      {
        id: "PRED-V2",
        type: "quiz_batch",
        stage: 2,
        title: "Chọn đúng cổng ga quá khứ",
        avatar: "char_thinking.png",
        draftRequired: true,
        lock: "past_gate",
        hint: "Were you...? → trả lời Yes/No. Where were you...? → kể nơi chốn.",
        items: [
          { id: "PV2-1", q: "Were you at the zoo last weekend?", options: ["Yes, I was.", "I was in London."], answer: "Yes, I was.", lock: "past_gate" },
          { id: "PV2-2", q: "Where were you last summer?", options: ["No, I wasn't.", "I was in Sydney."], answer: "I was in Sydney.", lock: "past_gate" },
        ],
      },
      vStep("V2_2B"),
      vStep("V2_3"),
      vStep("V3_1A"),
      vStep("V3_1B"),
      vStep("V3_2A"),
      {
        id: "PRED-V3",
        type: "quiz_batch",
        stage: 2,
        title: "Khay 1 ô hay khay nhiều ô?",
        avatar: "char_thinking.png",
        draftRequired: true,
        lock: "there_is_are",
        hint: "Đếm thấy 1 giữ nguyên; từ 2 trở lên thêm đuôi -s.",
        items: [
          { id: "PV3-1", q: "There are two computer ___.", options: ["room", "rooms"], answer: "rooms", lock: "there_is_are" },
          { id: "PV3-2", q: "There are three ___ at my school.", options: ["building", "buildings"], answer: "buildings", lock: "there_is_are" },
        ],
      },
      vStep("V3_2B"),
      vStep("V3_3"),
      {
        id: "Q-S2",
        type: "quiz_batch",
        stage: 2,
        title: "Câu hỏi nhanh: Ga quá khứ & There is/are",
        avatar: "char_thinking.png",
        draftRequired: true,
        hint: "Nhìn từ khóa last/yesterday và số lượng 1 vs 2+.",
        items: [
          { id: "S2-1", q: "Where ___ you last summer?", options: ["are", "were"], answer: "were", lock: "past_gate" },
          { id: "S2-2", q: "Where's he from? — He's from ___.", options: ["Britain", "in London"], answer: "Britain", lock: "past_gate" },
          { id: "S2-3", q: "There ___ one garden at my school.", options: ["is", "are"], answer: "is", lock: "there_is_are" },
          { id: "S2-4", q: "Where's your school? — It's in the ___.", options: ["village", "Bangkok"], answer: "village", lock: "there_is_are" },
        ],
      },
      {
        id: "DAD-Q2",
        type: "mic_step",
        stage: 2,
        title: "Nhịp 4: Nói nhanh với ba (Chặng 2)",
        avatar: "char_curious.png",
        draftRequired: false,
        dadId: "DAD-Q2",
        suggestBreak: true,
        hint: "Ghi âm 10–25s. Sau đó có thể bấm Nghỉ 2' để thư giãn mắt.",
      },

      // Stage 3: V4 + but_flip + V5 + a/an + Ex4 a&b + Mic DAD-Q3
      vStep("V4_1A"),
      vStep("V4_1B"),
      vStep("V4_2A"),
      {
        id: "PRED-V4",
        type: "quiz_batch",
        stage: 3,
        title: "Đoán hướng rẽ sau chữ BUT",
        avatar: "char_thinking.png",
        draftRequired: true,
        lock: "eat_drink_can_but",
        hint: "Gặp BUT là đổi ngược: can't → can, và can → can't.",
        items: [
          { id: "PV4-1", q: "He can't play badminton, but he ___ roller skate.", options: ["can (✓)", "can't (✗)"], answer: "can (✓)", lock: "eat_drink_can_but" },
          { id: "PV4-2", q: "I want some jam. — Bạn dùng ___?", options: ["eat (đĩa)", "drink (cốc)"], answer: "eat (đĩa)", lock: "eat_drink_can_but" },
        ],
      },
      vStep("V4_2B"),
      vStep("V4_3"),
      vStep("V5_1A"),
      vStep("V5_1B"),
      vStep("V5_2A"),
      {
        id: "PRED-V5",
        type: "quiz_batch",
        stage: 3,
        title: "Trước 'English teacher' dùng gì?",
        avatar: "char_thinking.png",
        draftRequired: true,
        lock: "subjects_jobs",
        hint: "Chữ cái đầu của English là nguyên âm E.",
        items: [
          { id: "PV5-1", q: "I want to be ___ English teacher.", options: ["a", "an"], answer: "an", lock: "subjects_jobs" },
          { id: "PV5-2", q: "Why do you like art? — ___ I want to be a painter.", options: ["Because", "When"], answer: "Because", lock: "subjects_jobs" },
        ],
      },
      vStep("V5_2B"),
      vStep("V5_3"),
      {
        id: "EX4",
        type: "ex4_cards",
        stage: 3,
        title: "Điền 2 thẻ Ex 4 (a: Sinh nhật & b: Giới thiệu)",
        avatar: "char_thinking.png",
        draftRequired: true,
        hint: "Thẻ a: không cần nhập tên thật nếu không muốn. Thẻ b: điền Viet Nam, tuổi, vị trí trường, môn học, nghề (a/an).",
      },
      {
        id: "DAD-Q3",
        type: "mic_step",
        stage: 3,
        title: "Nhịp 4: Nói nhanh với ba (Chặng 3)",
        avatar: "char_curious.png",
        draftRequired: false,
        dadId: "DAD-Q3",
        hint: "Ghi âm 10–25s giải thích nhanh quy tắc an English teacher và Why → Because.",
      },

      // Stage 4: Original Worksheet Exercises + Mastery Loop + End Screen
      {
        id: "EX1",
        type: "ex1_crop",
        stage: 4,
        title: "Ex 1. Look and write (8 lá cờ & 8 tranh/số)",
        avatar: "char_thinking.png",
        draftRequired: true,
        crop: "assets/crops/ex1_look_and_write.png",
        hint: "Bấm vào ảnh để phóng to! Xem kỹ số 30 (thirty), 45 (forty-five), 15 (fifteen).",
      },
      {
        id: "EX2",
        type: "ex2_crop",
        stage: 4,
        title: "Ex 2. Write the time (4 đồng hồ kim)",
        avatar: "char_thinking.png",
        draftRequired: true,
        crop: "assets/crops/ex2_clocks_row.png",
        hint: "Gõ giờ dạng số (ví dụ 8:00, 2:30, 7:45, 12:00) hoặc chữ (eight o'clock...).",
      },
      {
        id: "EX3",
        type: "ex3_reorder",
        stage: 4,
        title: "Ex 3. Sắp xếp từ thành câu (12 câu)",
        avatar: "char_thinking.png",
        draftRequired: true,
        hint: "Bấm chọn từng từ theo thứ tự đúng. Nhớ chữ viết hoa đầu câu và dấu chấm/hỏi ở cuối.",
      },
      {
        id: "EX5",
        type: "ex5_match",
        stage: 4,
        title: "Ex 5. Read and match (9 câu ↔ tranh a–i)",
        avatar: "char_thinking.png",
        draftRequired: true,
        crop: "assets/crops/ex5_pictures_a_h.png",
        hint: "Bấm vào cột tranh bên trái để phóng to rõ từng chữ a–i.",
      },
      {
        id: "EX6",
        type: "ex6_tickcross",
        stage: 4,
        title: "Ex 6. Tick (✓) or Cross (✗) — 5 câu",
        avatar: "char_thinking.png",
        draftRequired: true,
        hint: "Chú ý bẫy! Câu 2 nhãn ghi THÁNG 2 còn chữ ghi March; câu 4 kiểm tra tên sách trên ảnh.",
      },
      {
        id: "EX7",
        type: "ex7_unscramble",
        stage: 4,
        title: "Ex 7. Write the words (cắt nhịp 4 từ)",
        avatar: "char_thinking.png",
        draftRequired: true,
        crop: "assets/crops/ex7_words_strip.png",
        hint: "Gõ từng mảnh âm tiết gợi ý hoặc từ đầy đủ: Ma-lay-sia, Wed-nes-day, Eng-lish, play-ground.",
      },
      {
        id: "MASTERY",
        type: "mastery_loop",
        stage: 4,
        title: "Vòng lặp rà soát câu chưa vững (tối đa 2 vòng)",
        avatar: "char_thinking.png",
        draftRequired: false,
        hint: "Hệ thống tự gom câu sai, câu mở gợi ý và câu nghĩ quá 25 giây để ôn lại.",
      },
      {
        id: "END",
        type: "end_screen",
        stage: 4,
        title: "Hoàn thành buổi ôn tập!",
        avatar: "char_happy.png",
        draftRequired: false,
        hint: "",
      },
    ];
    return steps;
  }

  function currentStep() {
    return STATE.steps[STATE.stepIdx];
  }

  // ---------- Render Chrome ----------
  function renderTopBar() {
    const step = currentStep();
    document.querySelectorAll(".stage-btn").forEach((btn) => {
      btn.classList.toggle("active", Number(btn.dataset.stage) === step.stage);
    });
    const dotsWrap = $("progress-dots");
    dotsWrap.innerHTML = "";
    // Show compact progress (max 24 dots mapped across steps)
    const total = STATE.steps.length;
    const maxDots = 22;
    for (let i = 0; i < Math.min(total, maxDots); i++) {
      const mapped = Math.floor((i * total) / maxDots);
      const d = document.createElement("span");
      d.className = "prog-dot";
      if (mapped < STATE.stepIdx) d.classList.add("done");
      else if (mapped === STATE.stepIdx) d.classList.add("current");
      dotsWrap.appendChild(d);
    }
  }

  function updateDraftGateUI() {
    const step = currentStep();
    const card = $("draft-card");
    const chk = $("draft-checkbox");
    const btnNext = $("btn-next");

    if (step.draftRequired) {
      card.classList.toggle("required-pulse", !STATE.draftChecked);
      $("draft-note").textContent = STATE.draftChecked
        ? "✓ Tuyệt vời! Bây giờ có thể nộp đáp án hoặc qua tiếp."
        : "⚠ Bắt buộc tick ô trên trước khi nộp / qua bước tiếp.";
      chk.disabled = false;
      btnNext.disabled = !STATE.draftChecked;
    } else {
      card.classList.remove("required-pulse");
      $("draft-note").textContent = "Bước này không khóa nút — cứ tự tin luyện tập nhé!";
      chk.disabled = false;
      btnNext.disabled = false;
    }
  }

  function updateMicCardForStage(stage, forceDadId) {
    const dadList = (STATE.manifest && STATE.manifest.dad_human_voice) || [];
    const targetId = forceDadId || (stage === 1 ? "DAD-Q1" : stage === 2 ? "DAD-Q2" : "DAD-Q3");
    const item = dadList.find((d) => d.id === targetId);
    const card = $("mic-card");
    const playBtn = $("btn-play-dad");
    if (item) {
      $("dad-prompt-text").textContent = item.fallback_text;
      playBtn.classList.remove("hidden");
      playBtn.onclick = () => playDadAudio(item.file, item.fallback_text);
    }
    card.classList.toggle("active-mic", !!forceDadId);
  }

  function playDadAudio(filePath, fallbackText) {
    try {
      if (STATE.dadAudioEl) STATE.dadAudioEl.pause();
      const audio = new Audio(filePath);
      STATE.dadAudioEl = audio;
      audio.onerror = () => {
        setFeedback("Chưa có file ghi âm của ba — đọc lời nhắn chữ ở khung bên phải nhé!", "info");
      };
      audio.play().catch(() => {
        setFeedback(fallbackText ? "Chưa phát được âm thanh ba — đọc lời nhắn chữ nhé!" : "", "info");
      });
    } catch (_) {
      setFeedback("Đọc lời nhắn của ba ở khung bên phải nhé!", "info");
    }
  }

  // ---------- Step Renderers ----------
  function renderStep() {
    const step = currentStep();
    if (!step) return;

    STATE.stepStartTs = Date.now();
    STATE.hintUsedThisStep = false;
    STATE.draftChecked = false;
    STATE.exSubIdx = 0;
    STATE.pickedChip = null;
    $("draft-checkbox").checked = false;
    $("hint-card").classList.add("hidden");
    $("hint-text").textContent = step.hint || "";
    setFeedback("");
    setAvatar(step.avatar);

    $("step-badge").textContent = step.id === "END" ? "Hoàn thành" : `Chặng ${step.stage}`;
    $("step-title").textContent = step.title;
    $("step-meta").textContent = `${STATE.stepIdx + 1} / ${STATE.steps.length}`;

    renderTopBar();
    updateDraftGateUI();
    updateMicCardForStage(step.stage, step.dadId || null);

    $("btn-prev").disabled = STATE.stepIdx === 0;
    $("btn-next").textContent = step.id === "END" ? "Chơi lại ↺" : "Tiếp tục ▶";

    const body = $("stage-body");
    body.innerHTML = "";

    switch (step.type) {
      case "video":
        renderVideoStep(body, step);
        break;
      case "drag_3_boxes":
        renderDrag3Boxes(body, step);
        break;
      case "quiz_batch":
        renderQuizBatch(body, step);
        break;
      case "mic_step":
        renderMicStep(body, step);
        break;
      case "ex4_cards":
        renderEx4(body, step);
        break;
      case "ex1_crop":
        renderEx1(body, step);
        break;
      case "ex2_crop":
        renderEx2(body, step);
        break;
      case "ex3_reorder":
        renderEx3(body, step);
        break;
      case "ex5_match":
        renderEx5(body, step);
        break;
      case "ex6_tickcross":
        renderEx6(body, step);
        break;
      case "ex7_unscramble":
        renderEx7(body, step);
        break;
      case "mastery_loop":
        renderMasteryLoop(body, step);
        break;
      case "end_screen":
        renderEndScreen(body);
        break;
    }
  }

  function renderVideoStep(container, step) {
    const wrap = document.createElement("div");
    wrap.className = "video-wrap";

    const vid = document.createElement("video");
    vid.className = "lesson-video";
    vid.controls = true;
    vid.playsInline = true;
    vid.src = `videos/${step.id}.mp4`;

    const buildFallback = () => {
      wrap.innerHTML = "";
      const fb = document.createElement("div");
      fb.className = "video-fallback";
      const tag = document.createElement("span");
      tag.className = "vf-tag";
      tag.textContent = `${step.id} · Chế độ thẻ kịch bản (chưa có videos/${step.id}.mp4)`;
      const h = document.createElement("h3");
      h.style.margin = "0";
      h.textContent = step.title;

      const linesWrap = document.createElement("div");
      linesWrap.className = "vf-lines";
      const itemMap = Object.fromEntries(STATE.manifest.items.map((it) => [it.id, it]));
      (step.clip.audio_seq || []).forEach((iid) => {
        const it = itemMap[iid];
        if (!it) return;
        const row = document.createElement("div");
        row.className = "vf-line";
        const pill = document.createElement("span");
        pill.className = "lang-pill " + (it.lang === "en" ? "lang-en" : "lang-vi");
        pill.textContent = it.lang.toUpperCase();
        const txt = document.createElement("span");
        if (it.intentional_error) {
          txt.className = "vf-error";
          txt.textContent = `✗ [Cụm SAI cố ý] ${it.text}`;
        } else {
          txt.textContent = it.text;
        }
        row.appendChild(pill);
        row.appendChild(txt);
        linesWrap.appendChild(row);
      });

      const note = document.createElement("div");
      note.style.fontSize = "12px";
      note.style.color = "#6b7280";
      note.textContent = step.draftRequired
        ? "Đọc kỹ câu hỏi trên → tick 'Con đã làm nháp ra giấy rồi' ở cột phải để mở nút Tiếp tục."
        : "Khi hoàn tất render 25 MP4 ở Giai đoạn 3, khung này tự phát video có tiếng.";

      fb.appendChild(tag);
      fb.appendChild(h);
      fb.appendChild(linesWrap);
      fb.appendChild(note);
      wrap.appendChild(fb);
    };

    vid.onerror = buildFallback;
    vid.onended = () => {
      STATE.videoWatched[step.id] = true;
      setAvatar("char_happy.png");
      setFeedback("Đã xem xong clip! Bấm Tiếp tục khi sẵn sàng nhé.", "ok");
    };
    wrap.appendChild(vid);
    container.appendChild(wrap);
    vid.play().catch(() => {});
  }

  function renderDrag3Boxes(container, step) {
    const cards = [
      { word: "August", target: "in" },
      { word: "Thursdays", target: "on" },
      { word: "5:45", target: "at" },
    ];
    const placed = {};

    const boxWrap = document.createElement("div");
    boxWrap.className = "quiz-box";

    const tray = document.createElement("div");
    tray.className = "chip-tray";

    const boxes = document.createElement("div");
    boxes.className = "boxes-3";

    const defs = [
      { key: "in", cls: "in-box", title: "Hộp TO · IN (Tháng)" },
      { key: "on", cls: "on-box", title: "Hộp VỪA · ON (Thứ/Ngày)" },
      { key: "at", cls: "at-box", title: "Hộp NHỎ · AT (Giờ)" },
    ];

    const redraw = () => {
      tray.innerHTML = "";
      cards.forEach((c) => {
        if (placed[c.word]) return;
        const ch = document.createElement("button");
        ch.type = "button";
        ch.className = "drag-chip" + (STATE.pickedChip === c.word ? " picked" : "");
        ch.draggable = true;
        ch.textContent = c.word;
        ch.ondragstart = (e) => e.dataTransfer.setData("text/plain", c.word);
        ch.onclick = () => {
          STATE.pickedChip = STATE.pickedChip === c.word ? null : c.word;
          redraw();
        };
        tray.appendChild(ch);
      });
      if (!tray.children.length) {
        tray.innerHTML = '<span style="font-size:13px;color:#16a34a;font-weight:800;">Đã xếp đủ 3 thẻ — bấm Kiểm tra!</span>';
      }

      boxes.querySelectorAll(".drop-box").forEach((el) => {
        const key = el.dataset.key;
        const itemsWrap = el.querySelector(".placed-items");
        itemsWrap.innerHTML = "";
        cards.filter((c) => placed[c.word] === key).forEach((c) => {
          const ch = document.createElement("button");
          ch.type = "button";
          ch.className = "drag-chip";
          ch.textContent = c.word + " ×";
          ch.onclick = (e) => {
            e.stopPropagation();
            delete placed[c.word];
            redraw();
          };
          itemsWrap.appendChild(ch);
        });
      });
    };

    defs.forEach((d) => {
      const el = document.createElement("div");
      el.className = `drop-box ${d.cls}`;
      el.dataset.key = d.key;
      el.innerHTML = `<h4>${d.title}</h4><div class="placed-items" style="display:flex;flex-wrap:wrap;gap:6px;justify-content:center;margin-top:8px;"></div>`;
      el.ondragover = (e) => {
        e.preventDefault();
        el.classList.add("drag-over");
      };
      el.ondragleave = () => el.classList.remove("drag-over");
      el.ondrop = (e) => {
        e.preventDefault();
        el.classList.remove("drag-over");
        const word = e.dataTransfer.getData("text/plain");
        if (word) {
          placed[word] = d.key;
          STATE.pickedChip = null;
          redraw();
        }
      };
      el.onclick = () => {
        if (STATE.pickedChip) {
          placed[STATE.pickedChip] = d.key;
          STATE.pickedChip = null;
          redraw();
        }
      };
      boxes.appendChild(el);
    });

    const checkBtn = document.createElement("button");
    checkBtn.className = "btn btn-success";
    checkBtn.textContent = "✓ Kiểm tra 3 hộp";
    checkBtn.onclick = () => {
      if (!ensureDraftChecked(step)) return;
      const allPlaced = cards.every((c) => placed[c.word]);
      if (!allPlaced) {
        setFeedback("Kéo (hoặc bấm chọn) đủ cả 3 thẻ vào hộp trước nhé!", "bad");
        return;
      }
      const ok = cards.every((c) => placed[c.word] === c.target);
      setAvatar(ok ? "char_happy.png" : "char_curious.png");
      setFeedback(
        ok ? "Chính xác! August→in, Thursdays→on, 5:45→at." : "Chưa khớp hết rồi — xem lại: tháng(in), thứ(on), giờ(at)!",
        ok ? "ok" : "bad"
      );
      maybeFlagHesitationOrHint(step.lock, step.id, ok);
      logEvent({ item_id: step.id, is_correct: ok, hint_used: STATE.hintUsedThisStep, answer_given: JSON.stringify(placed) });
    };

    const helper = document.createElement("div");
    helper.style.cssText = "display:flex;justify-content:space-between;align-items:center;font-size:13px;color:#6b7280;";
    helper.innerHTML = "<span>Mẹo: kéo thả hoặc bấm chọn thẻ rồi bấm vào hộp đích.</span>";
    helper.appendChild(checkBtn);

    boxWrap.appendChild(tray);
    boxWrap.appendChild(boxes);
    boxWrap.appendChild(helper);
    container.appendChild(boxWrap);
    redraw();
  }

  function renderQuizBatch(container, step) {
    const items = step.items;
    const renderOne = () => {
      const it = items[STATE.exSubIdx];
      STATE.stepStartTs = Date.now();
      container.innerHTML = "";
      const box = document.createElement("div");
      box.className = "quiz-box";

      const tabs = document.createElement("div");
      tabs.className = "sub-tabs";
      items.forEach((x, idx) => {
        const t = document.createElement("button");
        t.className = "sub-tab" + (idx === STATE.exSubIdx ? " active" : "");
        t.textContent = `Câu ${idx + 1}`;
        t.onclick = () => {
          STATE.exSubIdx = idx;
          renderOne();
        };
        tabs.appendChild(t);
      });

      const q = document.createElement("div");
      q.className = "question-big";
      q.textContent = it.q;

      const grid = document.createElement("div");
      grid.className = "options-grid";
      it.options.forEach((opt) => {
        const b = document.createElement("button");
        b.className = "opt-btn";
        b.textContent = opt;
        b.onclick = () => {
          if (!ensureDraftChecked(step)) return;
          const ok = norm(opt) === norm(it.answer);
          grid.querySelectorAll(".opt-btn").forEach((x) => x.classList.remove("correct", "wrong"));
          b.classList.add(ok ? "correct" : "wrong");
          setAvatar(ok ? "char_happy.png" : "char_curious.png");
          setFeedback(ok ? "Chính xác! Rất vững luôn!" : `Chưa đúng rồi! Đáp án là: ${it.answer}`, ok ? "ok" : "bad");
          maybeFlagHesitationOrHint(it.lock || step.lock, it.id, ok);
          logEvent({ item_id: it.id, is_correct: ok, hint_used: STATE.hintUsedThisStep, answer_given: opt });
          if (ok && STATE.exSubIdx < items.length - 1) {
            setTimeout(() => {
              STATE.exSubIdx += 1;
              renderOne();
            }, 650);
          }
        };
        grid.appendChild(b);
      });

      const footer = document.createElement("div");
      footer.style.cssText = "display:flex;justify-content:space-between;align-items:center;font-size:13px;color:#6b7280;";
      footer.textContent = `Câu ${STATE.exSubIdx + 1} / ${items.length} — Làm nháp rồi chọn đáp án nhé.`;

      box.appendChild(tabs);
      box.appendChild(q);
      box.appendChild(grid);
      box.appendChild(footer);
      container.appendChild(box);
    };
    renderOne();
  }

  function renderMicStep(container, step) {
    const dadList = STATE.manifest.dad_human_voice || [];
    const item = dadList.find((d) => d.id === step.dadId) || {};
    const wrap = document.createElement("div");
    wrap.className = "quiz-box";
    wrap.style.justifyContent = "center";
    wrap.style.alignItems = "center";
    wrap.style.textAlign = "center";

    wrap.innerHTML = `
      <div class="vf-tag">Nhịp 4 · Ghi âm trả lời ba (10–25 giây)</div>
      <div class="question-big" style="max-width:740px;font-size:20px;">${item.fallback_text || ""}</div>
      <div style="display:flex;gap:10px;justify-content:center;flex-wrap:wrap;">
        <button id="stage-play-dad" class="btn btn-soft">▶ Nghe giọng ba</button>
        <button id="stage-skip-mic" class="btn btn-secondary">Bỏ qua (không có mic)</button>
      </div>
      <p style="margin:0;font-size:13px;color:#6b7280;">Dùng nút <b>🎙 Ghi âm</b> ở cột bên phải để thu 10–25s rồi nghe lại trước khi lưu. ${step.suggestBreak ? "Xong bước này bấm <b>Nghỉ 2'</b> ở góc trên để thư giãn mắt nhé!" : ""}</p>
    `;
    container.appendChild(wrap);
    $("stage-play-dad").onclick = () => playDadAudio(item.file, item.fallback_text);
    $("stage-skip-mic").onclick = () => {
      logEvent({ event_type: "mic_skipped", item_id: step.id, note: "no_mic_or_skipped" });
      nextStep();
    };
  }

  function renderEx4(container, step) {
    let tab = "a";
    const draw = () => {
      container.innerHTML = "";
      const box = document.createElement("div");
      box.className = "quiz-box";
      const tabs = document.createElement("div");
      tabs.className = "sub-tabs";
      ["a", "b"].forEach((k) => {
        const b = document.createElement("button");
        b.className = "sub-tab" + (tab === k ? " active" : "");
        b.textContent = k === "a" ? "Thẻ a · Vé mời sinh nhật" : "Thẻ b · Thẻ học sinh";
        b.onclick = () => { tab = k; draw(); };
        tabs.appendChild(b);
      });

      const card = document.createElement("div");
      card.className = "template-card";
      if (tab === "a") {
        card.innerHTML = `
          I am <input class="inline-inp" data-k="a1" placeholder="(1) tên gọi" />.
          I am <input class="inline-inp" data-k="a2" placeholder="(2) tuổi" style="width:74px" /> years old.
          My birthday is in <input class="inline-inp" data-k="a3" placeholder="(3) tháng" />.<br/>
          I want some <input class="inline-inp" data-k="a4" placeholder="(4) món ăn" /> and
          <input class="inline-inp" data-k="a5" placeholder="(5) đồ uống" /> at my party because they are my favourite
          <input class="inline-inp" data-k="a6" placeholder="(6) food" /> and
          <input class="inline-inp" data-k="a7" placeholder="(7) drink" />.
        `;
      } else {
        card.innerHTML = `
          Hello, my name is Linh. I am from <input class="inline-inp" data-k="b1" placeholder="(1) Viet Nam" />.
          I am <input class="inline-inp" data-k="b2" placeholder="(2) tuổi" style="width:74px" /> years old.
          I'm a pupil at Le Quy Don primary school. It's in the
          <select class="inline-inp" data-k="b3" style="width:155px">
            <option value="">(3) chọn nơi</option>
            <option value="city">city</option>
            <option value="town">town</option>
            <option value="village">village</option>
            <option value="mountains">mountains</option>
          </select>.<br/>
          I go to school from Mondays to Fridays. I have many subjects at school but I like
          <input class="inline-inp" data-k="b4" placeholder="(4) môn học" /> very much because I want to be a/an
          <input class="inline-inp" data-k="b5" placeholder="(5) nghề" />. I love my school, teachers and friends.
        `;
      }

      const saveBtn = document.createElement("button");
      saveBtn.className = "btn btn-success";
      saveBtn.textContent = "✓ Lưu thẻ " + tab.toUpperCase();
      saveBtn.onclick = () => {
        if (!ensureDraftChecked(step)) return;
        const vals = {};
        card.querySelectorAll("[data-k]").forEach((el) => { vals[el.dataset.k] = el.value.trim(); });
        const filled = Object.values(vals).filter(Boolean).length;
        setAvatar("char_happy.png");
        setFeedback(`Đã lưu thẻ ${tab.toUpperCase()} (${filled}/${Object.keys(vals).length} ô)!`, "ok");
        logEvent({ event_type: "ex4_save", item_id: `EX4-${tab.toUpperCase()}`, answer_given: JSON.stringify(vals), is_correct: filled >= 4 });
      };

      const foot = document.createElement("div");
      foot.style.cssText = "display:flex;justify-content:space-between;align-items:center;font-size:12.5px;color:#6b7280;";
      foot.innerHTML = "<span>Lưu ý riêng tư: có thể dùng biệt danh thay cho tên thật.</span>";
      foot.appendChild(saveBtn);

      box.appendChild(tabs);
      box.appendChild(card);
      box.appendChild(foot);
      container.appendChild(box);
    };
    draw();
  }

  function makeCropSplit(cropSrc, rightBuilder) {
    const split = document.createElement("div");
    split.className = "crop-split";

    const left = document.createElement("div");
    left.className = "crop-panel";
    const img = document.createElement("img");
    img.className = "crop-img";
    img.src = cropSrc;
    img.alt = "Ảnh đề cương gốc";
    img.onclick = () => openZoom(cropSrc);
    const tip = document.createElement("span");
    tip.className = "crop-tip";
    tip.textContent = "🔍 Bấm phóng to";
    left.appendChild(img);
    left.appendChild(tip);

    const right = document.createElement("div");
    right.className = "fields-panel";
    rightBuilder(right);

    split.appendChild(left);
    split.appendChild(right);
    return split;
  }

  function renderEx1(container, step) {
    let tab = "flags";
    const draw = () => {
      container.innerHTML = "";
      const el = makeCropSplit(step.crop, (right) => {
        const tabs = document.createElement("div");
        tabs.className = "sub-tabs";
        [
          { k: "flags", label: "Hàng 1: 8 lá cờ" },
          { k: "routines", label: "Hàng 2: 8 tranh & số" },
        ].forEach((t) => {
          const b = document.createElement("button");
          b.className = "sub-tab" + (tab === t.k ? " active" : "");
          b.textContent = t.label;
          b.onclick = () => { tab = t.k; draw(); };
          tabs.appendChild(b);
        });

        const list = STATE.bank.ex1_items[tab];
        const grid = document.createElement("div");
        grid.className = "mini-grid";
        list.forEach((it) => {
          const f = document.createElement("div");
          f.className = "mini-field";
          f.dataset.id = it.id;
          f.innerHTML = `<label>${it.label}</label><input type="text" placeholder="Gõ tiếng Anh..." />`;
          grid.appendChild(f);
        });

        const btn = document.createElement("button");
        btn.className = "btn btn-success";
        btn.textContent = "✓ Kiểm tra mục đang xem";
        btn.onclick = () => {
          if (!ensureDraftChecked(step)) return;
          let okCnt = 0;
          list.forEach((it) => {
            const f = grid.querySelector(`[data-id="${it.id}"]`);
            const val = norm(f.querySelector("input").value);
            const accepts = (it.accept || [it.answer]).map(norm);
            const ok = accepts.includes(val);
            f.classList.remove("ok", "bad");
            f.classList.add(ok ? "ok" : "bad");
            if (ok) okCnt += 1;
          });
          const allOk = okCnt === list.length;
          setAvatar(allOk ? "char_happy.png" : "char_curious.png");
          setFeedback(`Đúng ${okCnt}/${list.length} ô!`, allOk ? "ok" : "bad");
          logEvent({ item_id: `EX1-${tab}`, is_correct: allOk, answer_given: `${okCnt}/${list.length}` });
        };

        right.appendChild(tabs);
        right.appendChild(grid);
        right.appendChild(btn);
      });
      container.appendChild(el);
    };
    draw();
  }

  function renderEx2(container, step) {
    const list = STATE.bank.ex2_clocks;
    const el = makeCropSplit(step.crop, (right) => {
      const grid = document.createElement("div");
      grid.className = "mini-grid";
      list.forEach((it) => {
        const f = document.createElement("div");
        f.className = "mini-field";
        f.dataset.id = it.id;
        f.innerHTML = `<label>${it.label}</label><input type="text" placeholder="vd: 8:00 hoặc eight o'clock" />`;
        grid.appendChild(f);
      });

      const btn = document.createElement("button");
      btn.className = "btn btn-success";
      btn.textContent = "✓ Kiểm tra 4 đồng hồ";
      btn.onclick = () => {
        if (!ensureDraftChecked(step)) return;
        let okCnt = 0;
        list.forEach((it) => {
          const f = grid.querySelector(`[data-id="${it.id}"]`);
          const val = norm(f.querySelector("input").value);
          const ok = it.accept.some((a) => val.includes(norm(a))) || val === norm(it.answer);
          f.classList.remove("ok", "bad");
          f.classList.add(ok ? "ok" : "bad");
          if (ok) okCnt += 1;
          else addToRetry("in_on_at", it.id);
        });
        const allOk = okCnt === list.length;
        setAvatar(allOk ? "char_happy.png" : "char_curious.png");
        setFeedback(allOk ? "Tuyệt vời! Đọc đúng cả 4 đồng hồ!" : `Đúng ${okCnt}/4. Kiểm tra lại kim dài/ngắn nhé.`, allOk ? "ok" : "bad");
        logEvent({ item_id: "EX2", is_correct: allOk, answer_given: `${okCnt}/4` });
      };

      const note = document.createElement("p");
      note.style.cssText = "margin:0;font-size:12px;color:#6b7280;";
      note.textContent = "Mẹo: có thể bấm vào ảnh đồng hồ bên trái để nhìn rõ kim giờ và kim phút.";

      right.appendChild(grid);
      right.appendChild(note);
      right.appendChild(btn);
    });
    container.appendChild(el);
  }

  function renderEx3(container, step) {
    const list = STATE.bank.ex3_reorder_12;
    const draw = () => {
      const it = list[STATE.exSubIdx];
      STATE.stepStartTs = Date.now();
      container.innerHTML = "";
      const box = document.createElement("div");
      box.className = "quiz-box";

      const tabs = document.createElement("div");
      tabs.className = "sub-tabs";
      list.forEach((_, idx) => {
        const b = document.createElement("button");
        b.className = "sub-tab" + (idx === STATE.exSubIdx ? " active" : "");
        b.textContent = String(idx + 1);
        b.onclick = () => { STATE.exSubIdx = idx; draw(); };
        tabs.appendChild(b);
      });

      const tokens = shuffle(it.answer.replace(/([.?])$/, " $1").split(/\s+/));
      const picked = [];

      const ansLine = document.createElement("div");
      ansLine.className = "answer-line";
      const bankLine = document.createElement("div");
      bankLine.className = "word-bank";

      const redrawChips = () => {
        ansLine.innerHTML = "";
        picked.forEach((idx) => {
          const b = document.createElement("button");
          b.className = "word-chip placed";
          b.textContent = tokens[idx];
          b.onclick = () => {
            const p = picked.indexOf(idx);
            if (p >= 0) picked.splice(p, 1);
            redrawChips();
          };
          ansLine.appendChild(b);
        });
        bankLine.innerHTML = "";
        tokens.forEach((tk, idx) => {
          if (picked.includes(idx)) return;
          const b = document.createElement("button");
          b.className = "word-chip";
          b.textContent = tk;
          b.onclick = () => { picked.push(idx); redrawChips(); };
          bankLine.appendChild(b);
        });
      };
      redrawChips();

      const controls = document.createElement("div");
      controls.style.cssText = "display:flex;justify-content:space-between;align-items:center;gap:8px;";
      const resetBtn = document.createElement("button");
      resetBtn.className = "btn btn-secondary";
      resetBtn.textContent = "↺ Xếp lại";
      resetBtn.onclick = () => { picked.length = 0; redrawChips(); };

      const checkBtn = document.createElement("button");
      checkBtn.className = "btn btn-success";
      checkBtn.textContent = "✓ Kiểm tra câu";
      checkBtn.onclick = () => {
        if (!ensureDraftChecked(step)) return;
        const formed = picked.map((i) => tokens[i]).join(" ").replace(/\s+([.?])/g, "$1");
        const ok = norm(formed) === norm(it.answer);
        setAvatar(ok ? "char_happy.png" : "char_curious.png");
        setFeedback(ok ? `Chuẩn rồi! "${it.answer}"` : `Chưa đúng. Thử sắp xếp lại nhé!`, ok ? "ok" : "bad");
        maybeFlagHesitationOrHint(it.lock, it.id, ok);
        logEvent({ item_id: it.id, is_correct: ok, hint_used: STATE.hintUsedThisStep, answer_given: formed });
        if (ok && STATE.exSubIdx < list.length - 1) {
          setTimeout(() => { STATE.exSubIdx += 1; draw(); }, 700);
        }
      };

      controls.appendChild(resetBtn);
      controls.appendChild(checkBtn);

      box.appendChild(tabs);
      box.appendChild(ansLine);
      box.appendChild(bankLine);
      box.appendChild(controls);
      container.appendChild(box);
    };
    draw();
  }

  function renderEx5(container, step) {
    const list = STATE.bank.ex5_match_9;
    let page = 0;
    const perPage = 5;
    const picks = {};

    const draw = () => {
      container.innerHTML = "";
      const el = makeCropSplit(step.crop, (right) => {
        const tabs = document.createElement("div");
        tabs.className = "sub-tabs";
        [0, 1].forEach((p) => {
          const b = document.createElement("button");
          b.className = "sub-tab" + (page === p ? " active" : "");
          b.textContent = p === 0 ? "Câu 1–5" : "Câu 6–9";
          b.onclick = () => { page = p; draw(); };
          tabs.appendChild(b);
        });

        const rows = document.createElement("div");
        rows.style.cssText = "display:flex;flex-direction:column;gap:6px;flex:1;justify-content:center;";
        const slice = list.slice(page * perPage, page * perPage + perPage);
        slice.forEach((it) => {
          const r = document.createElement("div");
          r.className = "match-row";
          r.dataset.id = it.id;
          const opts = ["", "a", "b", "c", "d", "e", "f", "g", "h", "i"]
            .map((v) => `<option value="${v}" ${picks[it.id] === v ? "selected" : ""}>${v ? v.toUpperCase() : "--"}</option>`)
            .join("");
          r.innerHTML = `<span>${it.text}</span><select>${opts}</select>`;
          r.querySelector("select").onchange = (e) => { picks[it.id] = e.target.value; };
          rows.appendChild(r);
        });

        const btn = document.createElement("button");
        btn.className = "btn btn-success";
        btn.textContent = "✓ Kiểm tra 9 cặp nối";
        btn.onclick = () => {
          if (!ensureDraftChecked(step)) return;
          let okCnt = 0;
          list.forEach((it) => {
            const ok = (picks[it.id] || "") === it.answer;
            if (ok) okCnt += 1;
            else addToRetry(it.lock, it.id);
            const r = rows.querySelector(`[data-id="${it.id}"]`);
            if (r) { r.classList.remove("ok", "bad"); r.classList.add(ok ? "ok" : "bad"); }
          });
          const allOk = okCnt === list.length;
          setAvatar(allOk ? "char_happy.png" : "char_curious.png");
          setFeedback(`Đúng ${okCnt}/${list.length} cặp nối!`, allOk ? "ok" : "bad");
          logEvent({ item_id: "EX5", is_correct: allOk, answer_given: JSON.stringify(picks) });
        };

        right.appendChild(tabs);
        right.appendChild(rows);
        right.appendChild(btn);
      });
      container.appendChild(el);
    };
    draw();
  }

  function renderEx6(container, step) {
    const list = STATE.bank.ex6_tick_cross_5;
    const draw = () => {
      const it = list[STATE.exSubIdx];
      STATE.stepStartTs = Date.now();
      container.innerHTML = "";
      const cropSrc = STATE.exSubIdx === 0 ? "assets/crops/ex6_q1.png" : "assets/crops/ex6_q2_5.png";
      const el = makeCropSplit(cropSrc, (right) => {
        const tabs = document.createElement("div");
        tabs.className = "sub-tabs";
        list.forEach((_, idx) => {
          const b = document.createElement("button");
          b.className = "sub-tab" + (idx === STATE.exSubIdx ? " active" : "");
          b.textContent = `Câu ${idx + 1}`;
          b.onclick = () => { STATE.exSubIdx = idx; draw(); };
          tabs.appendChild(b);
        });

        const q = document.createElement("div");
        q.className = "question-big";
        q.style.fontSize = "19px";
        q.textContent = it.text;

        const grid = document.createElement("div");
        grid.className = "options-grid";
        [
          { v: "tick", label: "✓  Đúng (Tick)" },
          { v: "cross", label: "✗  Sai (Cross)" },
        ].forEach((opt) => {
          const b = document.createElement("button");
          b.className = "opt-btn";
          b.textContent = opt.label;
          b.onclick = () => {
            if (!ensureDraftChecked(step)) return;
            const ok = opt.v === it.answer;
            grid.querySelectorAll(".opt-btn").forEach((x) => x.classList.remove("correct", "wrong"));
            b.classList.add(ok ? "correct" : "wrong");
            setAvatar(ok ? "char_happy.png" : "char_curious.png");
            setFeedback(ok ? `Đúng rồi! ${it.explain}` : `Bẫy rồi! ${it.explain}`, ok ? "ok" : "bad");
            maybeFlagHesitationOrHint(it.lock, it.id, ok);
            logEvent({ item_id: it.id, is_correct: ok, hint_used: STATE.hintUsedThisStep, answer_given: opt.v });
            if (ok && STATE.exSubIdx < list.length - 1) {
              setTimeout(() => { STATE.exSubIdx += 1; draw(); }, 950);
            }
          };
          grid.appendChild(b);
        });

        right.appendChild(tabs);
        right.appendChild(q);
        right.appendChild(grid);
      });
      container.appendChild(el);
    };
    draw();
  }

  function renderEx7(container, step) {
    const list = STATE.bank.ex7_unscramble;
    const el = makeCropSplit(step.crop, (right) => {
      const grid = document.createElement("div");
      grid.className = "mini-grid";
      list.forEach((it) => {
        const f = document.createElement("div");
        f.className = "mini-field";
        f.dataset.id = it.id;
        f.innerHTML = `<label>${it.scrambled} → (${it.chunks.join(" · ")})</label><input type="text" placeholder="Gõ từ đúng..." />`;
        grid.appendChild(f);
      });

      const btn = document.createElement("button");
      btn.className = "btn btn-success";
      btn.textContent = "✓ Kiểm tra 4 từ";
      btn.onclick = () => {
        if (!ensureDraftChecked(step)) return;
        let okCnt = 0;
        list.forEach((it) => {
          const f = grid.querySelector(`[data-id="${it.id}"]`);
          const val = norm(f.querySelector("input").value);
          const ok = val === norm(it.answer);
          f.classList.remove("ok", "bad");
          f.classList.add(ok ? "ok" : "bad");
          if (ok) okCnt += 1;
        });
        const allOk = okCnt === list.length;
        setAvatar(allOk ? "char_happy.png" : "char_curious.png");
        setFeedback(`Đúng ${okCnt}/${list.length} từ!`, allOk ? "ok" : "bad");
        logEvent({ item_id: "EX7", is_correct: allOk, answer_given: `${okCnt}/${list.length}` });
      };

      const note = document.createElement("p");
      note.style.cssText = "margin:0;font-size:12px;color:#6b7280;";
      note.textContent = "Đã đối chiếu bản in gốc: mục 3 đúng là 'ehnigsl' ⇒ English.";

      right.appendChild(grid);
      right.appendChild(note);
      right.appendChild(btn);
    });
    container.appendChild(el);
  }

  function renderMasteryLoop(container) {
    // Deduplicate locks that need review
    const locks = [...new Set(STATE.retryQueue.map((x) => x.lock))];
    const variants = STATE.bank.mastery_loop_variants;

    if (!locks.length) {
      setAvatar("char_happy.png");
      const box = document.createElement("div");
      box.className = "quiz-box";
      box.style.alignItems = "center";
      box.style.justifyContent = "center";
      box.style.textAlign = "center";
      box.innerHTML = `
        <div class="vf-tag">Mastery Loop</div>
        <h2 style="margin:0;color:#16a34a;">Tuyệt vời! Không có câu nào cần lặp lại!</h2>
        <p style="margin:0;color:#6b7280;">Bấm <b>Tiếp tục ▶</b> để xem lời chúc của ba nhé.</p>
      `;
      container.appendChild(box);
      return;
    }

    let lockIdx = 0;
    let round = 1; // max 2 rounds
    let qIdx = 0;

    const drawLoop = () => {
      container.innerHTML = "";
      if (lockIdx >= locks.length) {
        setAvatar("char_happy.png");
        const done = document.createElement("div");
        done.className = "quiz-box";
        done.style.cssText = "align-items:center;justify-content:center;text-align:center;";
        done.innerHTML = `
          <h2 style="margin:0;color:#16a34a;">Đã hoàn tất Vòng lặp rà soát!</h2>
          <p style="margin:0;color:#6b7280;">Số câu đã sửa vững: <b>${STATE.masteredCount}</b> · Cờ đỏ báo ba: <b>${STATE.redFlags.length}</b>.</p>
        `;
        container.appendChild(done);
        return;
      }

      const lockKey = locks[lockIdx];
      const pack = variants[lockKey];
      const qList = round === 1 ? pack.loop1 : pack.loop2;
      const item = qList[qIdx];

      const box = document.createElement("div");
      box.className = "quiz-box";
      box.innerHTML = `<div style="display:flex;justify-content:space-between;align-items:center;">
        <span class="vf-tag">Vòng lặp ${round}/2 · Chủ điểm: ${lockKey}</span>
        <span style="font-size:12px;font-weight:700;color:#2563eb;">Clip chốt liên quan: ${pack.review_clip}</span>
      </div>`;

      const q = document.createElement("div");
      q.className = "question-big";
      q.textContent = item.q;

      const grid = document.createElement("div");
      grid.className = "options-grid";
      item.options.forEach((opt) => {
        const b = document.createElement("button");
        b.className = "opt-btn";
        b.textContent = opt;
        b.onclick = () => {
          const ok = norm(opt) === norm(item.answer);
          grid.querySelectorAll(".opt-btn").forEach((x) => x.classList.remove("correct", "wrong"));
          b.classList.add(ok ? "correct" : "wrong");
          logEvent({
            event_type: "mastery_loop",
            item_id: `${lockKey}_r${round}_q${qIdx + 1}`,
            is_correct: ok,
            loop_round: round,
            answer_given: opt,
            needs_dad_call: !ok && round === 2,
          });
          if (ok) {
            STATE.masteredCount += 1;
            setAvatar("char_happy.png");
            setFeedback("Sửa vững rồi!", "ok");
            setTimeout(() => {
              if (qIdx < qList.length - 1) qIdx += 1;
              else { lockIdx += 1; round = 1; qIdx = 0; }
              drawLoop();
            }, 650);
          } else if (round === 1) {
            setAvatar("char_curious.png");
            setFeedback(`Xem lại mẹo ${pack.review_clip} rồi thử Vòng lặp 2 (câu đơn giản nhất) nhé!`, "bad");
            setTimeout(() => {
              round = 2;
              qIdx = 0;
              drawLoop();
            }, 1100);
          } else {
            STATE.redFlags.push({ lock: lockKey, q: item.q, given: opt, expected: item.answer });
            setAvatar("char_curious.png");
            setFeedback("Đã gắn cờ đỏ để ba gọi ôn cùng sau buổi học — qua chủ điểm tiếp nhé!", "bad");
            setTimeout(() => {
              lockIdx += 1;
              round = 1;
              qIdx = 0;
              drawLoop();
            }, 1100);
          }
        };
        grid.appendChild(b);
      });

      const tip = document.createElement("p");
      tip.style.cssText = "margin:0;font-size:12px;color:#6b7280;text-align:center;";
      tip.textContent = round === 2 ? "Vòng 2: Nói to câu này vào mic 10s ở cột phải nếu cần nhé!" : `Gợi ý ôn lại: xem màn chốt ${pack.review_clip}.`;

      box.appendChild(q);
      box.appendChild(grid);
      box.appendChild(tip);
      container.appendChild(box);
    };
    drawLoop();
  }

  function launch25PetalsOnce() {
    if (STATE.celebrated) return;
    STATE.celebrated = true;
    const layer = $("petal-layer");
    layer.innerHTML = "";
    layer.classList.remove("hidden");
    const colors = (STATE.cfg.session.celebration && STATE.cfg.session.celebration.colors) || [
      "#FBCFE8", "#FDE68A", "#BFDBFE", "#BBF7D0", "#DDD6FE",
    ];
    for (let i = 0; i < 25; i++) {
      const p = document.createElement("span");
      p.className = "petal";
      p.style.left = `${(i * 4 + (i % 3) * 1.1) % 98}%`;
      p.style.background = colors[i % colors.length];
      p.style.animationDelay = `${(i % 7) * 0.12}s`;
      layer.appendChild(p);
    }
    setTimeout(() => {
      layer.classList.add("hidden");
      layer.innerHTML = "";
    }, 4400);
  }

  function renderEndScreen(container) {
    setAvatar("char_happy.png");
    const wish = (STATE.manifest.dad_human_voice || []).find((d) => d.id === "DAD-01_wish") || {};

    const wrap = document.createElement("div");
    wrap.className = "end-screen";
    wrap.innerHTML = `
      <img src="assets/char/char_happy.png" class="end-avatar" alt="Chúc mừng" />
      <h2 style="margin:0;color:#16a34a;font-size:26px;">Hoàn thành buổi ôn 40 phút!</h2>
      <div class="wish-box">
        <div style="font-size:12px;text-transform:uppercase;color:#ea580c;margin-bottom:4px;">💌 Lời chúc của ba</div>
        <div>${wish.fallback_text || "Chúc con thi thật bình tĩnh và làm bài thật tốt!"}</div>
      </div>
      <div class="summary-3">
        <div class="summary-card"><div class="big-num">4 / 4</div><div class="lbl">Chặng đã đi qua</div></div>
        <div class="summary-card"><div class="big-num">${STATE.masteredCount}</div><div class="lbl">Câu đã sửa vững</div></div>
        <div class="summary-card"><div class="big-num" style="font-size:18px;padding-top:8px;">${STATE.syncMode === "online" ? "🟢 Đã gửi" : "🟡 Lưu tạm"}</div><div class="lbl">Cờ đỏ báo ba: ${STATE.redFlags.length}</div></div>
      </div>
      <div style="display:flex;gap:10px;">
        <button id="btn-play-wish" class="btn btn-soft">▶ Nghe lời chúc của ba</button>
        <button id="btn-download-report" class="btn btn-primary">⬇ Tải báo cáo kết quả (.json)</button>
      </div>
    `;
    container.appendChild(wrap);

    const playWish = () => {
      if (!wish.file) return;
      const a = new Audio(wish.file);
      STATE.wishAudioEl = a;
      a.play().catch(() => {});
    };
    $("btn-play-wish").onclick = playWish;
    $("btn-download-report").onclick = () => {
      const payload = {
        session_id: STATE.sessionId,
        completed_at: new Date().toISOString(),
        mastered_count: STATE.masteredCount,
        red_flags: STATE.redFlags,
        logs: STATE.logs,
      };
      const blob = new Blob([JSON.stringify(payload, null, 2)], { type: "application/json" });
      const url = URL.createObjectURL(blob);
      const a = document.createElement("a");
      a.href = url;
      a.download = `${STATE.sessionId}_report.json`;
      a.click();
      URL.revokeObjectURL(url);
    };

    logEvent({ event_type: "session_complete", item_id: "END", note: `red_flags=${STATE.redFlags.length}` });
    playWish();
    launch25PetalsOnce();
  }

  // ---------- Guards & Navigation ----------
  function ensureDraftChecked(step) {
    if (step.draftRequired && !STATE.draftChecked) {
      $("draft-card").classList.add("required-pulse");
      setFeedback("⚠ Tick 'Con đã làm nháp ra giấy rồi' ở cột phải trước nhé!", "bad");
      return false;
    }
    return true;
  }

  function nextStep() {
    const step = currentStep();
    if (step.id === "END") {
      STATE.stepIdx = 0;
      STATE.celebrated = false;
      renderStep();
      return;
    }
    if (!ensureDraftChecked(step)) return;
    STATE.stepCompleted[step.id] = true;
    STATE.stepIdx = Math.min(STATE.steps.length - 1, STATE.stepIdx + 1);
    renderStep();
  }

  function prevStep() {
    if (STATE.stepIdx > 0) {
      STATE.stepIdx -= 1;
      renderStep();
    }
  }

  function jumpToStage(stageNum) {
    const idx = STATE.steps.findIndex((s) => s.stage === stageNum);
    if (idx >= 0) {
      STATE.stepIdx = idx;
      renderStep();
    }
  }

  function openZoom(src) {
    $("zoom-img").src = src;
    $("zoom-modal").classList.remove("hidden");
  }

  // ---------- Mic Recorder (10-25s) ----------
  function setupMic() {
    const startBtn = $("btn-mic-start");
    const stopBtn = $("btn-mic-stop");
    const sendBtn = $("btn-mic-send");
    const status = $("mic-status");
    const player = $("mic-playback");

    startBtn.onclick = async () => {
      try {
        const stream = await navigator.mediaDevices.getUserMedia({ audio: true });
        STATE.micChunks = [];
        STATE.micSec = 0;
        const mime = MediaRecorder.isTypeSupported("audio/webm") ? "audio/webm" : "";
        const rec = mime ? new MediaRecorder(stream, { mimeType: mime }) : new MediaRecorder(stream);
        STATE.micMime = rec.mimeType || "audio/webm";
        STATE.mediaRecorder = rec;

        rec.ondataavailable = (e) => { if (e.data && e.data.size > 0) STATE.micChunks.push(e.data); };
        rec.onstop = () => {
          stream.getTracks().forEach((t) => t.stop());
          clearInterval(STATE.micTimerHandle);
          const blob = new Blob(STATE.micChunks, { type: STATE.micMime });
          STATE.micBlob = blob;
          player.src = URL.createObjectURL(blob);
          player.classList.remove("hidden");
          sendBtn.classList.remove("hidden");
          startBtn.classList.remove("hidden");
          stopBtn.classList.add("hidden");
          status.textContent = `Đã thu ${STATE.micSec}s — nghe lại nhé`;
        };
        rec.start();
        startBtn.classList.add("hidden");
        stopBtn.classList.remove("hidden");
        sendBtn.classList.add("hidden");
        player.classList.add("hidden");
        status.textContent = "Đang ghi...";
        $("mic-timer").textContent = "0";
        STATE.micTimerHandle = setInterval(() => {
          STATE.micSec += 1;
          $("mic-timer").textContent = String(STATE.micSec);
          if (STATE.micSec >= 25 && rec.state === "recording") rec.stop();
        }, 1000);
      } catch (_) {
        status.textContent = "Không mở được micro";
        setFeedback("Thiết bị chưa có quyền micro — bạn vẫn tiếp tục bài học bình thường nhé!", "info");
      }
    };

    stopBtn.onclick = () => {
      if (STATE.mediaRecorder && STATE.mediaRecorder.state === "recording") {
        STATE.mediaRecorder.stop();
      }
    };

    sendBtn.onclick = () => {
      if (!STATE.micBlob) return;
      const reader = new FileReader();
      reader.onloadend = () => {
        const b64 = String(reader.result || "").split(",")[1] || "";
        logEvent({
          event_type: "mic_recording",
          item_id: currentStep().id,
          audio_base64: b64,
          audio_mime: STATE.micMime,
          note: `duration=${STATE.micSec}s`,
        });
        status.textContent = "✓ Đã lưu ghi âm";
        sendBtn.classList.add("hidden");
        setFeedback("Đã lưu bản ghi âm Nhịp 4!", "ok");
      };
      reader.readAsDataURL(STATE.micBlob);
    };
  }

  // ---------- Timers ----------
  function startTimers() {
    setInterval(() => {
      if (!STATE.paused && STATE.sessionSecLeft > 0) {
        STATE.sessionSecLeft -= 1;
        $("session-timer").textContent = formatMMSS(STATE.sessionSecLeft);
      }
    }, 1000);
  }

  function openBreak() {
    STATE.paused = true;
    STATE.breakSecLeft = (STATE.cfg.session.break_between_stages_sec || 120);
    $("break-timer").textContent = formatMMSS(STATE.breakSecLeft);
    $("break-overlay").classList.remove("hidden");
    clearInterval(STATE.breakTimerHandle);
    STATE.breakTimerHandle = setInterval(() => {
      STATE.breakSecLeft -= 1;
      $("break-timer").textContent = formatMMSS(STATE.breakSecLeft);
      if (STATE.breakSecLeft <= 0) closeBreak();
    }, 1000);
  }

  function closeBreak() {
    clearInterval(STATE.breakTimerHandle);
    $("break-overlay").classList.add("hidden");
    STATE.paused = false;
  }

  // ---------- Init ----------
  async function init() {
    const [cfg, manifest, timeline, bank] = await Promise.all([
      fetch("config.json").then((r) => r.json()),
      fetch("audio_manifest.json").then((r) => r.json()),
      fetch("scene_timeline.json").then((r) => r.json()),
      fetch("exercises_bank.json").then((r) => r.json()),
    ]);
    STATE.cfg = cfg;
    STATE.manifest = manifest;
    STATE.timeline = timeline;
    STATE.bank = bank;
    STATE.steps = buildSteps();

    const expectedPin = String((cfg.storage && cfg.storage.access_key) || "2026");
    const urlKey = new URLSearchParams(location.search).get("k");
    if (urlKey && urlKey === expectedPin) {
      STATE.accessKey = urlKey;
      $("pin-gate").classList.add("hidden");
      renderStep();
      startTimers();
    }

    $("pin-form").onsubmit = (e) => {
      e.preventDefault();
      const val = $("pin-input").value.trim();
      if (val === expectedPin) {
        STATE.accessKey = val;
        $("pin-gate").classList.add("hidden");
        $("pin-error").classList.add("hidden");
        checkBackendHealth();
        renderStep();
        startTimers();
      } else {
        $("pin-error").classList.remove("hidden");
      }
    };

    // Wire UI
    document.querySelectorAll(".stage-btn").forEach((b) => {
      b.onclick = () => jumpToStage(Number(b.dataset.stage));
    });
    $("draft-checkbox").onchange = (e) => {
      STATE.draftChecked = e.target.checked;
      updateDraftGateUI();
    };
    $("btn-next").onclick = nextStep;
    $("btn-prev").onclick = prevStep;
    $("btn-pause").onclick = () => {
      STATE.paused = !STATE.paused;
      $("btn-pause").textContent = STATE.paused ? "▶ Tiếp tục giờ" : "⏸ Tạm dừng";
      const vid = document.querySelector(".lesson-video");
      if (vid) STATE.paused ? vid.pause() : vid.play().catch(() => {});
    };
    $("btn-hint").onclick = () => {
      const box = $("hint-card");
      box.classList.toggle("hidden");
      if (!box.classList.contains("hidden")) {
        STATE.hintUsedThisStep = true;
        const step = currentStep();
        if (step.lock) addToRetry(step.lock, step.id);
      }
    };
    $("btn-break").onclick = openBreak;
    $("btn-end-break").onclick = closeBreak;
    $("btn-close-zoom").onclick = () => $("zoom-modal").classList.add("hidden");
    $("zoom-modal").onclick = (e) => {
      if (e.target.id === "zoom-modal") $("zoom-modal").classList.add("hidden");
    };
    setupMic();
  }

  async function checkBackendHealth() {
    const execUrl = (STATE.cfg && STATE.cfg.storage && STATE.cfg.storage.apps_script_exec_url) || "";
    if (!execUrl || execUrl.startsWith("REPLACE_")) {
      setSyncUI("local", "Lưu tạm");
      return;
    }
    try {
      const r = await fetch(`${execUrl}?k=${encodeURIComponent(STATE.accessKey)}`);
      const d = await r.json();
      setSyncUI(d && d.ok ? "online" : "error", d && d.ok ? "Đã kết nối" : "Sai key API");
    } catch (_) {
      setSyncUI("local", "Lưu tạm");
    }
  }

  init().catch((err) => {
    console.error(err);
    $("step-title").textContent = "Không tải được dữ liệu bài học (hãy chạy qua HTTP server).";
  });
})();
