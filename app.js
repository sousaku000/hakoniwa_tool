(() => {
  "use strict";

  const DB_NAME = "little-garden-local";
  const DB_VERSION = 1;
  const STORE = "game";
  const SAVE_KEY = "main";
  const MAX_IMAGE_BYTES = 5 * 1024 * 1024;
  const HUNGER = ["満腹", "普通", "空腹", "空腹限界"];
  const MOOD = ["最高", "良い", "普通", "悪い", "最悪"];

  let db;
  let state;
  let editingId = null;
  let pendingImage = null;
  let selectedId = null;
  let currentRoom = "shared";

  const $ = (id) => document.getElementById(id);
  const uid = () => (crypto.randomUUID ? crypto.randomUUID() : `${Date.now()}-${Math.random().toString(16).slice(2)}`);
  const now = () => Date.now();

  function openDB() {
    return new Promise((resolve, reject) => {
      const request = indexedDB.open(DB_NAME, DB_VERSION);
      request.onupgradeneeded = () => request.result.createObjectStore(STORE);
      request.onsuccess = () => resolve(request.result);
      request.onerror = () => reject(request.error);
    });
  }

  function readSave() {
    return new Promise((resolve, reject) => {
      const tx = db.transaction(STORE, "readonly");
      const req = tx.objectStore(STORE).get(SAVE_KEY);
      req.onsuccess = () => resolve(req.result || null);
      req.onerror = () => reject(req.error);
    });
  }

  function writeSave() {
    state.meta.updatedAt = now();
    return new Promise((resolve, reject) => {
      const tx = db.transaction(STORE, "readwrite");
      tx.objectStore(STORE).put(state, SAVE_KEY);
      tx.oncomplete = resolve;
      tx.onerror = () => reject(tx.error);
      tx.onabort = () => reject(tx.error || new Error("保存に失敗しました"));
    });
  }

  function defaultState() {
    return {
      schemaVersion: 1,
      meta: { createdAt: now(), updatedAt: now() },
      characters: [],
      growth: {},
      rooms: {
        shared: { background: "warm-room", placements: {} },
        individual: {}
      },
      settings: { animation: true, bgm: false, se: true, bgmVolume: 0.5, seVolume: 0.7 },
      runtime: { lastOpenedAt: now(), exchangeRemainingMs: null }
    };
  }

  function normalizeState(input) {
    if (!input || typeof input !== "object" || !Array.isArray(input.characters)) {
      throw new Error("バックアップの形式が正しくありません。");
    }
    const safe = defaultState();
    safe.meta = input.meta && typeof input.meta === "object" ? input.meta : safe.meta;
    safe.characters = input.characters.filter(c =>
      c && typeof c.id === "string" && typeof c.name === "string"
    );
    safe.growth = input.growth && typeof input.growth === "object" ? input.growth : {};
    safe.rooms = input.rooms && typeof input.rooms === "object" ? input.rooms : safe.rooms;
    safe.settings = { ...safe.settings, ...(input.settings || {}) };
    safe.runtime = { ...safe.runtime, ...(input.runtime || {}) };
    safe.schemaVersion = 1;
    for (const c of safe.characters) {
      if (!safe.growth[c.id]) safe.growth[c.id] = defaultGrowth();
    }
    return safe;
  }

  function defaultGrowth() {
    return {
      level: 1, exp: 0, hunger: 1, mood: 2, affinity: 0,
      hungerElapsedMs: 0, moodElapsedMs: 0, lastUpdatedAt: now(),
      cooldownUntil: 0, sleep: { wake: "08:00", sleep: "23:00" },
      evolutionStage: 0, unlockedEvents: [], seenEvents: []
    };
  }

  function getCharacter(id) { return state.characters.find(c => c.id === id); }
  function getGrowth(id) { return state.growth[id] || (state.growth[id] = defaultGrowth()); }

  function applyOfflineProgress() {
    const current = now();
    for (const character of state.characters) {
      const growth = getGrowth(character.id);
      const elapsed = Math.max(0, current - (growth.lastUpdatedAt || current));
      if (!elapsed) continue;
      // Offline progression: apply basic EXP by hourly segments.
      // Detailed hunger/mood probability tuning remains a later balancing step.
      const hours = elapsed / 3600000;
      growth.exp += hours * 0.5;
      growth.lastUpdatedAt = current;
      processLevelUps(growth);
    }
    state.runtime.lastOpenedAt = current;
  }

  function expNeeded(level) { return Math.ceil(100 * Math.pow(1.2, Math.max(0, level - 1))); }
  function processLevelUps(growth) {
    while (growth.exp >= expNeeded(growth.level)) {
      growth.exp -= expNeeded(growth.level);
      growth.level += 1;
    }
  }

  function showScreen(name) {
    document.querySelectorAll(".screen").forEach(el => el.classList.toggle("active", el.id === `screen-${name}`));
    document.querySelectorAll(".nav-button").forEach(el => el.classList.toggle("active", el.dataset.screen === name));
    if (name === "characters") renderCharacterList();
    if (name === "encyclopedia") renderEncyclopedia();
  }

  function renderRoom() {
    const layer = $("characterLayer");
    layer.replaceChildren();
    const visible = currentRoom === "shared"
      ? state.characters
      : state.characters.filter(c => c.id === selectedId);
    $("emptyRoom").classList.toggle("hidden", visible.length > 0);
    $("roomCaption").textContent = currentRoom === "shared" ? "みんなが過ごすお部屋" : "選んだ子のお部屋";
    for (const [index, character] of visible.entries()) {
      const growth = getGrowth(character.id);
      const placement = state.rooms.shared.placements[character.id] || { x: 25 + (index % 3) * 25, y: 58 };
      const button = document.createElement("button");
      button.className = `pet${selectedId === character.id ? " selected" : ""}`;
      button.style.left = `${placement.x}%`;
      button.style.top = `${placement.y}%`;
      button.type = "button";
      button.setAttribute("aria-label", `${character.name}を選択`);
      if (character.image) {
        const img = document.createElement("img");
        img.src = character.image;
        img.alt = "";
        button.append(img);
      } else {
        const placeholder = document.createElement("span");
        placeholder.className = "pet-placeholder";
        placeholder.textContent = "🐣";
        button.append(placeholder);
      }
      const name = document.createElement("span");
      name.className = "pet-name";
      name.textContent = character.name;
      button.append(name);
      button.addEventListener("click", (event) => {
        event.stopPropagation();
        selectedId = character.id;
        renderRoom();
        renderSelected();
        showPendingEventsPlaceholder();
      });
      layer.append(button);
    }
    renderSelected();
  }

  function renderSelected() {
    const panel = $("selectedPanel");
    const character = selectedId ? getCharacter(selectedId) : null;
    panel.classList.toggle("hidden", !character);
    if (!character) return;
    const growth = getGrowth(character.id);
    $("selectedName").textContent = character.name;
    $("selectedLevel").textContent = `Lv.${growth.level}`;
    $("statHunger").textContent = HUNGER[growth.hunger] || "普通";
    $("statMood").textContent = MOOD[growth.mood] || "普通";
    $("statAffinity").textContent = growth.affinity;
  }

  function showPendingEventsPlaceholder() {
    // Special-event playback is added in the event-system implementation phase.
  }

  function renderCharacterList() {
    const list = $("characterList");
    list.replaceChildren();
    if (!state.characters.length) {
      const note = document.createElement("p");
      note.className = "empty-note";
      note.textContent = "まだキャラクターが登録されていません。新規登録からお迎えできます。";
      list.append(note);
      return;
    }
    for (const character of state.characters) {
      const growth = getGrowth(character.id);
      const card = document.createElement("article");
      card.className = "character-card";
      if (character.image) {
        const img = document.createElement("img");
        img.src = character.image;
        img.alt = "";
        card.append(img);
      } else {
        const ph = document.createElement("div");
        ph.className = "card-placeholder";
        ph.textContent = "🐣";
        card.append(ph);
      }
      const info = document.createElement("div");
      info.className = "card-info";
      const name = document.createElement("strong");
      name.textContent = character.name;
      const level = document.createElement("span");
      level.textContent = `Lv.${growth.level}`;
      info.append(name, level);
      const actions = document.createElement("div");
      actions.className = "card-actions";
      const edit = document.createElement("button");
      edit.textContent = "編集";
      edit.addEventListener("click", () => openEditor(character.id));
      const remove = document.createElement("button");
      remove.textContent = "削除";
      remove.addEventListener("click", () => deleteCharacter(character.id));
      actions.append(edit, remove);
      card.append(info, actions);
      list.append(card);
    }
  }

  function renderEncyclopedia() {
    const list = $("encyclopediaList");
    list.replaceChildren();
    for (const character of state.characters) {
      const row = document.createElement("article");
      row.className = "character-card";
      if (character.image) {
        const img = document.createElement("img");
        img.src = character.image;
        img.alt = "";
        row.append(img);
      } else {
        const ph = document.createElement("div");
        ph.className = "card-placeholder";
        ph.textContent = "🐣";
        row.append(ph);
      }
      const info = document.createElement("div");
      info.className = "card-info";
      const name = document.createElement("strong");
      name.textContent = character.name;
      const desc = document.createElement("span");
      desc.textContent = character.personality || "プロフィール未登録";
      info.append(name, desc);
      row.append(info);
      list.append(row);
    }
  }

  function openEditor(id = null) {
    editingId = id;
    pendingImage = null;
    const character = id ? getCharacter(id) : null;
    $("characterForm").reset();
    $("characterImage").required = !character?.image;
    $("editorTitle").textContent = character ? "キャラクターを編集" : "新しいキャラクター";
    $("characterName").value = character?.name || "";
    $("characterPersonality").value = character?.personality || "";
    $("characterFirstPerson").value = character?.firstPerson || "";
    $("characterSecondPerson").value = character?.secondPerson || "";
    $("characterOther").value = character?.other || "";
    $("imagePreview").innerHTML = character?.image ? `<img alt="" src="${character.image}">` : "+";
    $("editorMessage").textContent = "";
    showScreen("editor");
  }

  async function fileToDataURL(file) {
    if (file.size > MAX_IMAGE_BYTES) throw new Error("画像は5MB以下にしてください。");
    if (!["image/png", "image/jpeg", "image/webp"].includes(file.type)) {
      throw new Error("PNG・JPG・WebP画像を選択してください。");
    }
    return new Promise((resolve, reject) => {
      const reader = new FileReader();
      reader.onload = () => resolve(reader.result);
      reader.onerror = () => reject(new Error("画像を読み込めませんでした。"));
      reader.readAsDataURL(file);
    });
  }

  async function saveCharacter(event) {
    event.preventDefault();
    try {
      const name = $("characterName").value.trim();
      if (!name) throw new Error("名前を入力してください。");
      const old = editingId ? getCharacter(editingId) : null;
      const image = pendingImage || old?.image;
      if (!image) throw new Error("通常画像を登録してください。");
      const id = old?.id || uid();
      const character = {
        id, name, image,
        personality: $("characterPersonality").value.trim(),
        firstPerson: $("characterFirstPerson").value.trim(),
        secondPerson: $("characterSecondPerson").value.trim(),
        other: $("characterOther").value.trim(),
        createdAt: old?.createdAt || now(),
        updatedAt: now()
      };
      if (old) state.characters = state.characters.map(c => c.id === id ? character : c);
      else {
        state.characters.push(character);
        state.growth[id] = defaultGrowth();
      }
      await writeSave();
      selectedId = id;
      showScreen("characters");
      renderRoom();
    } catch (error) {
      $("editorMessage").textContent = error.message || "保存に失敗しました。";
    }
  }

  async function deleteCharacter(id) {
    const character = getCharacter(id);
    if (!character || !confirm(`「${character.name}」を削除しますか？育成データも削除されます。`)) return;
    state.characters = state.characters.filter(c => c.id !== id);
    delete state.growth[id];
    delete state.rooms.shared.placements[id];
    for (const c of state.characters) {
      if (c.relationships) c.relationships = c.relationships.filter(r => r.characterId !== id);
    }
    if (selectedId === id) selectedId = null;
    await writeSave();
    renderCharacterList();
    renderRoom();
  }

  async function care(type) {
    const character = selectedId ? getCharacter(selectedId) : null;
    if (!character) return;
    const growth = getGrowth(character.id);
    if (growth.cooldownUntil > now()) {
      $("careMessage").textContent = `あと${Math.ceil((growth.cooldownUntil - now()) / 60000)}分待ってね。`;
      return;
    }
    if (type === "feed") {
      growth.hunger = Math.max(0, growth.hunger - 2);
      growth.mood = Math.max(0, growth.mood - 2);
      growth.exp += 5;
      $("careMessage").textContent = `${character.name}にごはんをあげたよ。`;
    } else if (type === "poke") {
      const moodUp = Math.floor(Math.random() * 3);
      const affinityUp = Math.floor(Math.random() * 3);
      growth.mood = Math.max(0, growth.mood - moodUp);
      growth.affinity = Math.min(100, growth.affinity + affinityUp);
      growth.exp += 3;
      $("careMessage").textContent = `${character.name}をつっついたよ。`;
    } else {
      const moodUp = Math.floor(Math.random() * 3);
      const affinityUp = Math.floor(Math.random() * 3);
      growth.mood = Math.max(0, growth.mood - moodUp);
      growth.affinity = Math.min(100, growth.affinity + affinityUp);
      growth.exp += 10;
      $("careMessage").textContent = `${character.name}と遊んだよ。`;
    }
    growth.cooldownUntil = now() + 10 * 60 * 1000;
    growth.lastUpdatedAt = now();
    processLevelUps(growth);
    await writeSave();
    renderSelected();
  }

  function setupEvents() {
    document.querySelectorAll(".nav-button").forEach(button =>
      button.addEventListener("click", () => showScreen(button.dataset.screen)));
    $("settingsShortcut").addEventListener("click", () => showScreen("settings"));
    $("addCharacterButton").addEventListener("click", () => openEditor());
    $("emptyAddButton").addEventListener("click", () => openEditor());
    $("backToCharacters").addEventListener("click", () => showScreen("characters"));
    $("cancelEditor").addEventListener("click", () => showScreen("characters"));
    $("characterForm").addEventListener("submit", saveCharacter);
    $("characterImage").addEventListener("change", async (event) => {
      const file = event.target.files?.[0];
      if (!file) return;
      try {
        pendingImage = await fileToDataURL(file);
        $("imagePreview").innerHTML = `<img alt="" src="${pendingImage}">`;
        $("editorMessage").textContent = "";
      } catch (error) {
        $("editorMessage").textContent = error.message;
        event.target.value = "";
      }
    });
    $("deselectButton").addEventListener("click", () => { selectedId = null; renderRoom(); });
    $("room").addEventListener("click", (event) => {
      if (event.target.closest(".pet")) return;
      selectedId = null;
      renderRoom();
    });
    document.querySelectorAll("[data-care]").forEach(button =>
      button.addEventListener("click", () => care(button.dataset.care)));
    document.querySelectorAll("[data-room]").forEach(button => button.addEventListener("click", () => {
      currentRoom = button.dataset.room;
      document.querySelectorAll("[data-room]").forEach(b => b.classList.toggle("active", b === button));
      renderRoom();
    }));
    $("animationToggle").addEventListener("change", async (event) => {
      state.settings.animation = event.target.checked;
      document.body.classList.toggle("reduce-motion", !event.target.checked);
      await writeSave();
    });
    $("exportButton").addEventListener("click", exportBackup);
    $("importFile").addEventListener("change", importBackup);
    $("deleteAllButton").addEventListener("click", async () => {
      if (!confirm("すべてのキャラクターとセーブデータを削除します。この操作は元に戻せません。")) return;
      state = defaultState();
      selectedId = null;
      await writeSave();
      renderRoom();
      showScreen("settings");
      $("settingsMessage").textContent = "すべてのデータを削除しました。";
    });
  }

  function exportBackup() {
    const blob = new Blob([JSON.stringify(state)], { type: "application/json" });
    const url = URL.createObjectURL(blob);
    const anchor = document.createElement("a");
    anchor.href = url;
    anchor.download = `little-garden-backup-${new Date().toISOString().slice(0,10)}.json`;
    anchor.click();
    URL.revokeObjectURL(url);
    $("settingsMessage").textContent = "バックアップを書き出しました。";
  }

  async function importBackup(event) {
    const file = event.target.files?.[0];
    if (!file) return;
    try {
      if (file.size > 100 * 1024 * 1024) throw new Error("バックアップファイルが大きすぎます。");
      const parsed = JSON.parse(await file.text());
      const restored = normalizeState(parsed);
      if (!confirm("現在のセーブデータを読み込んだ内容で置き換えますか？")) return;
      state = restored;
      await writeSave();
      selectedId = null;
      renderRoom();
      $("settingsMessage").textContent = "バックアップを復元しました。";
    } catch (error) {
      $("settingsMessage").textContent = error.message || "読み込みに失敗しました。";
    } finally {
      event.target.value = "";
    }
  }

  async function init() {
    try {
      db = await openDB();
      const saved = await readSave();
      state = saved ? normalizeState(saved) : defaultState();
      applyOfflineProgress();
      await writeSave();
      $("animationToggle").checked = state.settings.animation !== false;
      document.body.classList.toggle("reduce-motion", !state.settings.animation);
      setupEvents();
      renderRoom();
      renderCharacterList();
    } catch (error) {
      document.body.innerHTML = `<main style="padding:24px;color:#51483f"><h1>保存領域を開けませんでした</h1><p>このブラウザでIndexedDBが利用できるか確認してください。</p><p>${String(error.message || error)}</p></main>`;
    }
  }

  if ("serviceWorker" in navigator && (location.protocol === "https:" || location.hostname === "localhost")) {
    window.addEventListener("load", () => navigator.serviceWorker.register("./service-worker.js").catch(() => {}));
  }

  init();
})();
