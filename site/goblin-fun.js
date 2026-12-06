/* Local-only rewards, name generator, share card, and goblin easter eggs. */
(() => {
  "use strict";

  const STORE_KEY = "ipgoblin.fun.v1";
  const BADGES = [
    { id: "first-haul", title: "Packet Plodder", description: "Finish your first speed test.", earn: (s, n) => n >= 1 },
    { id: "edge-sprinter", title: "Edge Sprinter", description: "Download at 100 Mbps or faster.", earn: (s) => s.down >= 100 },
    { id: "haul-boss", title: "Haul Boss", description: "Download at 500 Mbps or faster.", earn: (s) => s.down >= 500 },
    { id: "upload-ogre", title: "Upload Ogre", description: "Upload at 25 Mbps or faster.", earn: (s) => s.up >= 25 },
    { id: "blink-goblin", title: "Blink Goblin", description: "Keep latency at 30 ms or lower.", earn: (s) => s.ping <= 30 },
    { id: "lightning-gremlin", title: "Lightning Gremlin", description: "Keep latency at 10 ms or lower.", earn: (s) => s.ping <= 10 },
    { id: "cave-regular", title: "Cave Regular", description: "Run three speed tests.", earn: (s, n) => n >= 3 },
    { id: "cave-legend", title: "Cave Legend", description: "Run ten speed tests.", earn: (s, n) => n >= 10 },
  ];

  const LOOT = {
    common: [
      { id: "bent-spoon", name: "Bent Spoon", icon: "🥄" },
      { id: "packet-crumb", name: "Packet Crumb", icon: "🍞" },
      { id: "goblin-sock", name: "Goblin Sock", icon: "🧦" },
      { id: "mystery-pebble", name: "Mystery Pebble", icon: "🪨" },
    ],
    rare: [
      { id: "slime-crystal", name: "Slime Crystal", icon: "💎" },
      { id: "lost-key", name: "Lost Key", icon: "🗝️" },
      { id: "shiny-button", name: "Shiny Button", icon: "🔘" },
    ],
    epic: [
      { id: "golden-packet", name: "Golden Packet", icon: "📦" },
      { id: "dragon-router", name: "Dragon Router", icon: "🐉" },
      { id: "moonlit-modem", name: "Moonlit Modem", icon: "🌙" },
    ],
    legendary: [
      { id: "edge-crown", name: "Crown of the Edge", icon: "👑" },
      { id: "ten-gig-goblet", name: "10-Gig Goblet", icon: "🏆" },
    ],
  };
  const ITEMS = Object.values(LOOT).flat();
  const NAMES = [
    "GRIMBLE", "WORTNOSE", "GRUBNUK", "SKITTER", "MUDFLAP", "NIBBLES", "GRISTLE",
    "SNIVEL", "KNUCKLES", "FESTER", "DRIBBLE", "GOBBO", "SCABBY", "BOGWART",
  ];
  const CARD_TAUNTS = [
    "The goblins have reviewed your packets. They remain confused.",
    "A respectable haul. The cave accountant is suspicious.",
    "Your packets ran faster than the goblins expected. Rude.",
    "The goblins demand a rematch. They have been warming up for hours.",
    "Speed measured. Dignity not measured.",
  ];

  const byId = (id) => document.getElementById(id);
  const storage = {
    read() {
      try {
        const saved = JSON.parse(localStorage.getItem(STORE_KEY) || "null");
        if (saved && saved.version === 1 && Number.isInteger(saved.tests) &&
            Array.isArray(saved.badges) && saved.loot && typeof saved.loot === "object") {
          const badges = [...new Set(saved.badges.filter((id) => BADGES.some((badge) => badge.id === id)))];
          const loot = {};
          for (const item of ITEMS) {
            if (Number.isSafeInteger(saved.loot[item.id]) && saved.loot[item.id] > 0) {
              loot[item.id] = saved.loot[item.id];
            }
          }
          const lastDrop = saved.lastDrop;
          const validDrop = lastDrop && itemById(lastDrop.id) &&
            LOOT[lastDrop.tier] && LOOT[lastDrop.tier].some((item) => item.id === lastDrop.id)
            ? lastDrop : null;
          return {
            version: 1,
            tests: Math.max(0, saved.tests),
            badges,
            loot,
            lastDrop: validDrop,
            title: typeof saved.title === "string" ? saved.title : "",
          };
        }
      } catch { /* Storage can be unavailable in private browsing. */ }
      return { version: 1, tests: 0, badges: [], loot: {}, lastDrop: null, title: "" };
    },
    write(state) {
      try { localStorage.setItem(STORE_KEY, JSON.stringify(state)); } catch { /* Rewards still work for this visit. */ }
    },
  };
  const state = storage.read();
  let latestStats = null;
  let latestDrop = state.lastDrop;
  let newBadges = [];
  let toastTimer = 0;
  const boopTimers = new WeakMap();

  function toast(message) {
    const node = byId("toast");
    if (!node) return;
    clearTimeout(toastTimer);
    node.textContent = message;
    node.hidden = false;
    toastTimer = setTimeout(() => { node.hidden = true; }, 2600);
  }

  function itemById(id) {
    return ITEMS.find((item) => item.id === id) || null;
  }

  function syncTitleOptions() {
    const select = byId("gp-title");
    if (!select) return;
    const selected = BADGES.some((badge) => badge.title === (select.value || state.title))
      ? (select.value || state.title)
      : "";
    select.replaceChildren(new Option("No title (yet)", ""));
    for (const badge of BADGES) {
      if (!state.badges.includes(badge.id)) continue;
      select.add(new Option(badge.title, badge.title));
    }
    select.value = selected;
    state.title = selected;
    storage.write(state);
  }

  function renderCollection() {
    const panel = byId("reward-panel");
    const drop = byId("loot-drop");
    const badgeList = byId("badge-list");
    const lootList = byId("loot-collection");
    if (!panel || !drop || !badgeList || !lootList) return;

    panel.hidden = state.tests === 0;
    if (latestDrop) {
      const item = itemById(latestDrop.id);
      drop.textContent = item
        ? `Latest drop: ${item.icon} ${item.name} (${latestDrop.tier}). Duplicates stack in your sack.`
        : "Run another test to see what the goblins find.";
    } else {
      drop.textContent = "Run a speed test to earn your first goblin-sized treasure.";
    }

    badgeList.replaceChildren();
    const earned = BADGES.filter((badge) => state.badges.includes(badge.id));
    if (!earned.length) {
      const empty = document.createElement("li");
      empty.className = "reward-empty";
      empty.textContent = "No badges yet. The goblins are waiting.";
      badgeList.append(empty);
    }
    for (const badge of earned) {
      const li = document.createElement("li");
      const title = document.createElement("span");
      title.className = "badge-title";
      title.textContent = badge.title;
      li.append(title, ` — ${badge.description}`);
      if (newBadges.includes(badge.id)) {
        const fresh = document.createElement("strong");
        fresh.textContent = " NEW";
        li.append(fresh);
      }
      badgeList.append(li);
    }

    lootList.replaceChildren();
    const collected = ITEMS.filter((item) => Number.isInteger(state.loot[item.id]) && state.loot[item.id] > 0);
    if (!collected.length) {
      const empty = document.createElement("li");
      empty.className = "reward-empty";
      empty.textContent = "Nothing in the sack yet.";
      lootList.append(empty);
    }
    for (const item of collected) {
      const li = document.createElement("li");
      li.textContent = `${item.icon} ${item.name} ×${state.loot[item.id]}`;
      lootList.append(li);
    }
  }

  function reward(stats) {
    if (![stats.down, stats.up, stats.ping, stats.jitter].every(Number.isFinite)) return;
    latestStats = stats;
    state.tests += 1;
    newBadges = [];
    for (const badge of BADGES) {
      if (!state.badges.includes(badge.id) && badge.earn(stats, state.tests)) {
        state.badges.push(badge.id);
        newBadges.push(badge.id);
      }
    }

    const tier = stats.down >= 1000 ? "legendary"
      : stats.down >= 500 ? "epic"
        : stats.down >= 100 ? "rare" : "common";
    const choices = LOOT[tier];
    const item = choices[Math.floor(Math.random() * choices.length)];
    state.loot[item.id] = (state.loot[item.id] || 0) + 1;
    latestDrop = state.lastDrop = { id: item.id, tier };
    storage.write(state);

    const share = byId("sp-share");
    const privacy = byId("share-privacy");
    if (share) share.hidden = false;
    if (privacy) privacy.hidden = false;
    syncTitleOptions();
    renderCollection();
    toast(`The goblins found ${item.name}!`);
  }

  function randomName() {
    const input = byId("gp-name");
    if (!input) return;
    let next = NAMES[Math.floor(Math.random() * NAMES.length)];
    if (NAMES.length > 1 && next === input.value) {
      next = NAMES[(NAMES.indexOf(next) + 1) % NAMES.length];
    }
    input.value = next;
    input.dispatchEvent(new Event("input", { bubbles: true }));
    input.focus();
  }

  function formatMbps(value) {
    return new Intl.NumberFormat("en-US", { maximumFractionDigits: 2 }).format(value);
  }

  function formatMs(value) {
    return new Intl.NumberFormat("en-US", { maximumFractionDigits: 1 }).format(value);
  }

  function drawCard(stats) {
    const canvas = document.createElement("canvas");
    canvas.width = 1200;
    canvas.height = 630;
    const ctx = canvas.getContext("2d");
    if (!ctx) throw new Error("This browser cannot draw the goblin card.");

    ctx.fillStyle = "#0d1408";
    ctx.fillRect(0, 0, canvas.width, canvas.height);
    ctx.strokeStyle = "#7dff3c";
    ctx.lineWidth = 3;
    ctx.strokeRect(28, 28, canvas.width - 56, canvas.height - 56);
    ctx.fillStyle = "#16240d";
    ctx.fillRect(52, 52, canvas.width - 104, canvas.height - 104);

    ctx.fillStyle = "#ffc63c";
    ctx.font = "700 34px ui-monospace, monospace";
    ctx.fillText("IP GOBLIN  /  SPEED-TEST LOOT", 92, 116);
    ctx.fillStyle = "#7dff3c";
    ctx.font = "700 82px ui-monospace, monospace";
    ctx.fillText(`${formatMbps(stats.down)} Mbps`, 92, 224);
    ctx.fillStyle = "#e7ffd8";
    ctx.font = "28px ui-monospace, monospace";
    ctx.fillText("DOWNLOAD", 96, 266);

    const metrics = [
      ["UPLOAD", `${formatMbps(stats.up)} Mbps`],
      ["LATENCY", `${formatMs(stats.ping)} ms`],
      ["JITTER", `${formatMs(stats.jitter)} ms`],
    ];
    metrics.forEach(([label, value], index) => {
      const x = 96 + index * 352;
      ctx.fillStyle = "#9bbd83";
      ctx.font = "700 22px ui-monospace, monospace";
      ctx.fillText(label, x, 368);
      ctx.fillStyle = "#f0e4c8";
      ctx.font = "700 34px ui-monospace, monospace";
      ctx.fillText(value, x, 416);
    });

    const item = latestDrop && itemById(latestDrop.id);
    ctx.fillStyle = "#ffc63c";
    ctx.font = "700 26px ui-monospace, monospace";
    ctx.fillText(item ? `LOOT: ${item.name}` : "LOOT: PACKET CRUMB", 96, 492);
    ctx.fillStyle = "#e7ffd8";
    ctx.font = "italic 25px ui-monospace, monospace";
    ctx.fillText(CARD_TAUNTS[Math.floor(Math.random() * CARD_TAUNTS.length)], 96, 548, 980);
    ctx.fillStyle = "#9bbd83";
    ctx.font = "20px ui-monospace, monospace";
    ctx.fillText("ipgoblin.com  •  No IP or location included", 96, 580);
    return canvas;
  }

  function download(blob) {
    const url = URL.createObjectURL(blob);
    const link = document.createElement("a");
    link.href = url;
    link.download = "ip-goblin-speed-loot.png";
    link.click();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
    toast("Goblin card downloaded. Show the cave.");
  }

  async function shareCard() {
    if (!latestStats) return;
    try {
      const canvas = drawCard(latestStats);
      const blob = await new Promise((resolve) => canvas.toBlob(resolve, "image/png"));
      if (!blob) throw new Error("The goblins could not finish drawing the card.");
      const file = typeof File === "function"
        ? new File([blob], "ip-goblin-speed-loot.png", { type: "image/png" })
        : null;
      let shareSupported = false;
      try {
        shareSupported = !!(file && navigator.share && navigator.canShare && navigator.canShare({ files: [file] }));
      } catch { /* Fall back to downloading the card. */ }
      if (shareSupported) {
        try {
          await navigator.share({ files: [file], title: "My IP Goblin speed-test loot" });
          toast("Your goblin card has escaped the cave.");
          return;
        } catch (error) {
          if (error && error.name === "AbortError") return;
        }
      }
      download(blob);
    } catch (error) {
      if (error && error.name === "AbortError") return;
      toast(error && error.message ? error.message : "The goblins could not make your card.");
    }
  }

  const BOOP_LINES = [
    "Boop registered. The goblin demands snacks.",
    "The goblin has been booped. It will remember this.",
    "That goblin was not expecting a boop. Nobody was.",
    "Boop! A tiny amount of goblin chaos escapes.",
  ];

  function boop(goblin) {
    goblin.classList.remove("is-booped");
    void goblin.offsetWidth;
    goblin.classList.add("is-booped");
    clearTimeout(boopTimers.get(goblin));
    boopTimers.set(goblin, setTimeout(() => goblin.classList.remove("is-booped"), 500));
    toast(BOOP_LINES[Math.floor(Math.random() * BOOP_LINES.length)]);
  }

  function init() {
    syncTitleOptions();
    renderCollection();

    const nameButton = byId("gp-name-generate");
    if (nameButton) nameButton.addEventListener("click", randomName);
    const titleSelect = byId("gp-title");
    if (titleSelect) {
      titleSelect.addEventListener("change", () => {
        state.title = titleSelect.value;
        storage.write(state);
      });
    }
    const shareButton = byId("sp-share");
    if (shareButton) shareButton.addEventListener("click", shareCard);
    document.addEventListener("goblin:speedtest", (event) => {
      if (event.detail) reward(event.detail);
    });

    document.querySelectorAll(".goblin-boop").forEach((goblin) => {
      goblin.addEventListener("click", () => boop(goblin));
      goblin.addEventListener("keydown", (event) => {
        if (event.key === "Enter" || event.key === " ") {
          event.preventDefault();
          boop(goblin);
        }
      });
    });

    let spell = "";
    document.addEventListener("keydown", (event) => {
      const target = event.target;
      if (event.repeat || target.isContentEditable ||
          /^(INPUT|TEXTAREA|SELECT)$/.test(target.tagName)) return;
      if (!/^[a-z]$/i.test(event.key)) return;
      spell = (spell + event.key.toLowerCase()).slice(-6);
      if (spell === "goblin") {
        spell = "";
        const goblins = document.querySelectorAll(".goblin-boop");
        if (goblins.length) boop(goblins[Math.floor(Math.random() * goblins.length)]);
        else toast("The goblins heard you. They are pretending not to.");
      }
    });
  }

  window.GoblinFun = {
    selectedTitle() {
      const select = byId("gp-title");
      const title = select ? select.value : state.title;
      return BADGES.some((badge) => badge.title === title && state.badges.includes(badge.id))
        ? title : "";
    },
  };

  if (document.readyState === "loading") {
    document.addEventListener("DOMContentLoaded", init);
  } else {
    init();
  }
})();
