// ==================== OPENLIGADB KONFIGURATION ====================
const OPENLIGA_URL = "https://api.openligadb.de/getmatchdata/bl1/2026/Union";

// ==================== GLOBALER STATE ====================
let MATCHES = [];
let currentUser = null;
let currentDisplayName = "";
let isAdmin = false;
let sonderLocked = false;
let allProfiles = {};
let userTips = {};
let officialResults = {};
let lastSyncMessage = "";
let lastSyncIsError = false;

// Chart-State für Führungswechsel, Meilensteine & interaktiven Spieltag-Inspektor
let lastChartState = {
  matchdays: [],
  series: [],
  selectedIndex: null
};

const CHART_COLORS = [
  "#E4002B", // Union-Rot
  "#F59E0B", // Gold / Gelb
  "#34D399", // Grün
  "#60A5FA", // Blau
  "#C084FC", // Violett
  "#FB923C", // Rost / Orange
  "#2DD4BF", // Petrol
  "#F472B6"  // Pink
];

// ==================== ADMIN SYNC MIT OPENLIGADB ====================
async function syncOpenLigaToFirebase(btn) {
  if (!isAdmin) return;
  if (btn) btn.disabled = true;
  lastSyncIsError = false;
  lastSyncMessage = "Rufe Daten von OpenLigaDB ab…";
  updateSyncStatusUI();

  try {
    const resp = await fetch(OPENLIGA_URL);
    if (!resp.ok) throw new Error("OpenLigaDB HTTP-Fehler: " + resp.status);
    const rawMatches = await resp.json();
    if (!Array.isArray(rawMatches) || rawMatches.length === 0) {
      throw new Error("OpenLigaDB hat 0 Spiele für bl1/2026/Union zurückgegeben.");
    }

    const matchesMap = {};
    rawMatches.forEach((m) => {
      const id = "ol_" + m.matchID;
      const isoDate = m.matchDateTimeUTC || m.matchDateTime;
      matchesMap[id] = {
        id,
        md: m.group?.groupOrderID || 0,
        date: isoDate,
        kickoffMs: new Date(isoDate).getTime(),
        home: m.team1?.teamName || "Heim",
        away: m.team2?.teamName || "Gast"
      };
    });

    const mergedResults = { ...officialResults };
    let newResultsCount = 0;
    const now = Date.now();

    rawMatches.forEach((m) => {
      const id = "ol_" + m.matchID;
      const kickoff = new Date(m.matchDateTimeUTC || m.matchDateTime).getTime();

      if (now >= kickoff && Array.isArray(m.matchResults) && m.matchResults.length > 0) {
        const latestRes = m.matchResults.find(r => r.resultTypeID === 2)
          || m.matchResults[m.matchResults.length - 1];

        if (latestRes && latestRes.pointsTeam1 !== null && latestRes.pointsTeam2 !== null) {
          const existing = mergedResults[id];
          if (!existing || existing.isLive === true || m.matchIsFinished) {
            mergedResults[id] = {
              home: Number(latestRes.pointsTeam1),
              away: Number(latestRes.pointsTeam2),
              isLive: !m.matchIsFinished
            };
            newResultsCount++;
          }
        }
      }
    });

    await db.ref("tippspiel/matches").set(matchesMap);
    await db.ref("tippspiel/results").set(mergedResults);
    await db.ref("tippspiel/openligaLastSync").set(firebase.database.ServerValue.TIMESTAMP);

    const matchCount = Object.keys(matchesMap).length;
    lastSyncIsError = false;
    lastSyncMessage = `✓ Synchronisiert: ${matchCount} Spiele & ${newResultsCount} Ergebnisse in Firebase gespeichert.`;
    updateSyncStatusUI();
  } catch (err) {
    console.error("OpenLigaDB Sync Fehler:", err);
    lastSyncIsError = true;
    lastSyncMessage = "Fehler: " + (err.code || err.message);
    updateSyncStatusUI();
  } finally {
    if (btn) btn.disabled = false;
  }
}

function updateSyncStatusUI() {
  const statusEl = document.getElementById("adminSyncStatus");
  if (!statusEl) return;
  statusEl.style.color = lastSyncIsError ? "var(--red)" : "var(--ok-green)";
  statusEl.textContent = lastSyncMessage;
}

function loadLastSyncTimestamp() {
  db.ref("tippspiel/openligaLastSync").on("value", (snap) => {
    const el = document.getElementById("adminLastSyncTime");
    if (!el) return;
    const ts = snap.val();
    if (!ts) {
      el.textContent = "Letzter Sync: noch nie";
      return;
    }
    const formatted = new Date(ts).toLocaleString("de-DE", {
      weekday: "short",
      day: "2-digit",
      month: "2-digit",
      year: "numeric",
      hour: "2-digit",
      minute: "2-digit"
    });
    el.textContent = `Letzter Sync: ${formatted} Uhr`;
  });
}

// ==================== SONDERTIPPS SPERRE (ADMIN) ====================
async function toggleSonderLock() {
  if (!isAdmin) return;
  const btn = document.getElementById("btnToggleSonderLock");
  if (btn) btn.disabled = true;
  try {
    await db.ref("tippspiel/sonderLocked").set(!sonderLocked);
  } catch (err) {
    alert("Fehler beim Ändern des Status: " + err.message);
  } finally {
    if (btn) btn.disabled = false;
  }
}

function applySonderLockUI() {
  const statusEl = document.getElementById("adminSonderLockStatus");
  const toggleBtn = document.getElementById("btnToggleSonderLock");
  if (statusEl && toggleBtn) {
    if (sonderLocked) {
      statusEl.innerHTML = `<span style="color:var(--red); font-weight:600;">🔒 Gesperrt</span> – Spieler können Sondertipps nicht mehr ändern.`;
      toggleBtn.textContent = "🔓 Wieder freigeben";
      toggleBtn.style.background = "var(--ok-green)";
    } else {
      statusEl.innerHTML = `<span style="color:var(--ok-green); font-weight:600;">🔓 Offen</span> – Spieler können Sondertipps abgeben & ändern.`;
      toggleBtn.textContent = "🔒 Sondertipps schließen";
      toggleBtn.style.background = "var(--red)";
    }
  }

  const fieldPairs = [
    { input: "sonderPlatz", btn: "btnSonderPlatz" },
    { input: "sonderHinrunde", btn: "btnSonderHr" },
    { input: "sonderTorschuetze", btn: "btnSonderTs" }
  ];

  fieldPairs.forEach(({ input, btn }) => {
    const inpEl = document.getElementById(input);
    const btnEl = document.getElementById(btn);
    if (inpEl) inpEl.disabled = sonderLocked;
    if (btnEl) {
      btnEl.disabled = sonderLocked;
      if (sonderLocked) {
        btnEl.textContent = "🔒 Geschlossen";
        btnEl.classList.remove("saved");
        btnEl.style.opacity = "0.65";
        btnEl.style.cursor = "not-allowed";
      } else {
        btnEl.textContent = "Speichern";
        btnEl.style.opacity = "1";
        btnEl.style.cursor = "pointer";
      }
    }
  });
}

// ==================== AUTH UI HELPER ====================
function switchAuthTab(tab) {
  clearAuthMessages();
  document.getElementById("loginForm").style.display = tab === "login" ? "block" : "none";
  document.getElementById("registerForm").style.display = tab === "register" ? "block" : "none";
  document.getElementById("resetForm").style.display = tab === "reset" ? "block" : "none";

  document.getElementById("tabLogin").classList.toggle("active", tab === "login");
  document.getElementById("tabRegister").classList.toggle("active", tab === "register");
}

function clearAuthMessages() {
  document.getElementById("authError").style.display = "none";
  document.getElementById("authSuccess").style.display = "none";
}

function showAuthError(msg) {
  const err = document.getElementById("authError");
  err.textContent = msg;
  err.style.display = "block";
  document.getElementById("authSuccess").style.display = "none";
}

function showAuthSuccess(msg) {
  const suc = document.getElementById("authSuccess");
  suc.textContent = msg;
  suc.style.display = "block";
  document.getElementById("authError").style.display = "none";
}

function mapAuthError(code) {
  switch (code) {
    case "auth/invalid-email": return "Bitte gib eine gültige E-Mail-Adresse ein.";
    case "auth/user-not-found":
    case "auth/wrong-password":
    case "auth/invalid-credential": return "E-Mail-Adresse oder Passwort ist falsch.";
    case "auth/email-already-in-use": return "Diese E-Mail-Adresse wird bereits verwendet.";
    case "auth/weak-password": return "Das Passwort muss mindestens 6 Zeichen lang sein.";
    case "auth/too-many-requests": return "Zu viele Versuche. Bitte warte kurz und versuche es erneut.";
    default: return "Fehler bei der Anmeldung (" + code + ").";
  }
}

// ==================== AUTH ACTIONS ====================
async function handleLogin(e) {
  e.preventDefault();
  clearAuthMessages();
  const email = document.getElementById("loginEmail").value.trim();
  const password = document.getElementById("loginPassword").value;
  const btn = document.getElementById("btnLoginSubmit");
  btn.disabled = true;

  try {
    await auth.signInWithEmailAndPassword(email, password);
  } catch (err) {
    showAuthError(err.code ? mapAuthError(err.code) : err.message);
  } finally {
    btn.disabled = false;
  }
}

async function handleRegister(e) {
  e.preventDefault();
  clearAuthMessages();
  const displayName = document.getElementById("regDisplayName").value.trim();
  const email = document.getElementById("regEmail").value.trim();
  const password = document.getElementById("regPassword").value;
  const btn = document.getElementById("btnRegisterSubmit");

  if (displayName.length < 2) {
    showAuthError("Der Anzeigename muss mindestens 2 Zeichen lang sein.");
    return;
  }

  btn.disabled = true;
  try {
    const cred = await auth.createUserWithEmailAndPassword(email, password);
    await cred.user.updateProfile({ displayName });
    await db.ref("tippspiel/profiles/" + cred.user.uid).set({
      displayName: displayName,
      updatedAt: firebase.database.ServerValue.TIMESTAMP
    });
  } catch (err) {
    showAuthError(err.code ? mapAuthError(err.code) : err.message);
  } finally {
    btn.disabled = false;
  }
}

async function handlePasswordReset(e) {
  e.preventDefault();
  clearAuthMessages();
  const email = document.getElementById("resetEmail").value.trim();
  const btn = document.getElementById("btnResetSubmit");
  btn.disabled = true;

  try {
    await auth.sendPasswordResetEmail(email);
    showAuthSuccess("Falls ein Account existiert, wurde ein Link zum Zurücksetzen gesendet.");
  } catch (err) {
    showAuthError(err.code ? mapAuthError(err.code) : err.message);
  } finally {
    btn.disabled = false;
  }
}

function handleLogout() {
  auth.signOut();
}

// ==================== AUTH STATE LISTENER ====================
auth.onAuthStateChanged(async (user) => {
  if (!user) {
    currentUser = null;
    isAdmin = false;
    document.getElementById("authScreen").style.display = "flex";
    document.getElementById("appContainer").style.display = "none";
    return;
  }

  currentUser = user;
  document.getElementById("authScreen").style.display = "none";
  document.getElementById("appContainer").style.display = "block";

  await initUserSession(user);
});

async function initUserSession(user) {
  if (typeof USE_LOCAL_JSON !== "undefined" && USE_LOCAL_JSON) {
    isAdmin = true;
  } else {
    try {
      const adminSnap = await db.ref("admins/" + user.uid).once("value");
      isAdmin = adminSnap.val() === true;
    } catch (_) {
      isAdmin = false;
    }
  }
  document.getElementById("navAdminBtn").style.display = isAdmin ? "block" : "none";

  const profileRef = db.ref("tippspiel/profiles/" + user.uid);
  const profileSnap = await profileRef.once("value");
  if (profileSnap.exists() && profileSnap.val().displayName) {
    currentDisplayName = profileSnap.val().displayName;
  } else {
    currentDisplayName = user.displayName || user.email.split("@")[0];
    await profileRef.set({
      displayName: currentDisplayName,
      updatedAt: firebase.database.ServerValue.TIMESTAMP
    });
  }
  document.getElementById("headerDisplayName").textContent = currentDisplayName;

  db.ref("tippspiel/matches").on("value", (snap) => {
    const val = snap.val();
    MATCHES = Array.isArray(val) ? val : (val ? Object.values(val) : []);
    MATCHES.sort((a, b) => a.md - b.md || new Date(a.date) - new Date(b.date));
    renderMatches();
    if (isAdmin) renderAdminMatches();
    if (document.getElementById("view-monkeytipps")?.style.display === "block") {
      renderMonkeyTipps();
    }
  }, (err) => {
    console.error("Fehler beim Laden von tippspiel/matches:", err);
    const container = document.getElementById("matchesList");
    if (container) {
      container.innerHTML = `<div class="info-note" style="color:var(--red);">Datenbank-Lesefehler (matches): ${escapeHtml(err.message || err.code)}</div>`;
    }
  });

  db.ref("tippspiel/sonderLocked").on("value", (snap) => {
    sonderLocked = snap.val() === true;
    applySonderLockUI();
  });

  db.ref("tippspiel/profiles").on("value", (snap) => {
    allProfiles = snap.val() || {};
    if (allProfiles[user.uid]?.displayName) {
      currentDisplayName = allProfiles[user.uid].displayName;
      document.getElementById("headerDisplayName").textContent = currentDisplayName;
    }
    renderLeaderboard();
  });

  db.ref("tippspiel/results").on("value", (snap) => {
    officialResults = snap.val() || {};
    renderMatches();
    if (isAdmin) renderAdminMatches();
    renderLeaderboard();
    if (document.getElementById("view-monkeytipps")?.style.display === "block") {
      renderMonkeyTipps();
    }
  });

  db.ref("tippspiel/tips:" + user.uid).on("value", (snap) => {
    userTips = snap.val() || {};
    renderMatches();
  });

  loadUserSondertipps(user.uid);
  if (isAdmin) loadAdminSonderResults();
}

// ==================== PROFIL / ANZEIGENAME BEARBEITEN ====================
function openProfileModal() {
  document.getElementById("profileEmailLabel").textContent = currentUser?.email || "";
  document.getElementById("editDisplayNameInput").value = currentDisplayName;
  document.getElementById("profileMsg").style.display = "none";
  document.getElementById("profileModal").style.display = "flex";
}

function closeProfileModal() {
  document.getElementById("profileModal").style.display = "none";
}

async function saveDisplayName() {
  if (!currentUser) return;
  const newName = document.getElementById("editDisplayNameInput").value.trim();
  const msgEl = document.getElementById("profileMsg");

  if (newName.length < 2 || newName.length > 24) {
    msgEl.className = "auth-msg error";
    msgEl.textContent = "Bitte wähle einen Namen zwischen 2 und 24 Zeichen.";
    msgEl.style.display = "block";
    return;
  }

  try {
    await currentUser.updateProfile({ displayName: newName });
    await db.ref("tippspiel/profiles/" + currentUser.uid).update({
      displayName: newName,
      updatedAt: firebase.database.ServerValue.TIMESTAMP
    });
    currentDisplayName = newName;
    document.getElementById("headerDisplayName").textContent = newName;
    closeProfileModal();
  } catch (err) {
    msgEl.className = "auth-msg error";
    msgEl.textContent = "Fehler beim Speichern: " + err.message;
    msgEl.style.display = "block";
  }
}

// ==================== NAVIGATION ====================
function switchView(viewName) {
  document.querySelectorAll(".view-section").forEach(sec => sec.style.display = "none");
  document.querySelectorAll(".tab").forEach(btn => btn.classList.remove("active"));

  const target = document.getElementById("view-" + viewName);
  if (target) target.style.display = "block";
  const activeBtn = document.querySelector(`.tab[data-view="${viewName}"]`);
  if (activeBtn) activeBtn.classList.add("active");

  if (viewName === "tabelle") renderLeaderboard();
  if (viewName === "monkeytipps") renderMonkeyTipps();
  if (viewName === "admin" && isAdmin) {
    renderAdminMatches();
    applySonderLockUI();
  }
}

// ==================== SPIELE & TIPPABGABE ====================
function isMatchLocked(dateIso) {
  return Date.now() >= new Date(dateIso).getTime();
}

function isUnionTeam(name) {
  return (name || "").toLowerCase().includes("union");
}

async function saveMatchTip(matchId) {
  if (!currentUser) return;
  const match = MATCHES.find(m => m.id === matchId);
  if (!match || isMatchLocked(match.date)) return;

  const rawH = document.getElementById(`tip_${matchId}_h`).value;
  const rawA = document.getElementById(`tip_${matchId}_a`).value;
  const btn = document.getElementById(`btn_tip_${matchId}`);

  if (rawH === "" || rawA === "") {
    btn.className = "tip-save-btn error";
    btn.textContent = "Beide Tore!";
    return;
  }

  const h = Math.max(0, Math.min(20, parseInt(rawH, 10)));
  const a = Math.max(0, Math.min(20, parseInt(rawA, 10)));

  btn.textContent = "Speichert…";
  try {
    await db.ref(`tippspiel/tips:${currentUser.uid}/${matchId}`).set({ home: h, away: a });
    btn.className = "tip-save-btn saved";
    btn.textContent = "Gespeichert ✓";
  } catch (err) {
    btn.className = "tip-save-btn error";
    btn.textContent = "Gesperrt / Fehler!";
    console.error(err);
  }
}

// ==================== ZENTRALE HELPER FÜR LIVE- & ERGEBNIS-DARSTELLUNG ====================
function getMatchLiveState(match, res, tip, options = {}) {
  const { hideFinishedMetaLabel = false } = options;
  const hasTip = tip && tip.home !== "" && tip.away !== "";
  const effectiveRes = res || { home: 0, away: 0 };
  const isLive = !res || res.isLive === true;
  const pts = hasTip ? calculatePoints(tip, effectiveRes) : 0;

  const dateStr = new Date(match.date).toLocaleString("de-DE", {
    weekday: "short", day: "2-digit", month: "2-digit", hour: "2-digit", minute: "2-digit"
  });
  const statusHtml = res
    ? (isLive
      ? `<span class="live-pill"><span class="live-dot"></span>LIVE · ${res.home} : ${res.away}</span>`
      : (hideFinishedMetaLabel ? "" : `<span>Endstand: ${res.home} : ${res.away}</span>`))
    : `<span>Anstoß · ${dateStr} Uhr</span>`;

  let badgeClass = "badge p0";
  if (pts === 4) badgeClass = "badge p4";
  else if (pts === 3) badgeClass = "badge p3";
  else if (pts === 2) badgeClass = "badge p2";
  if (isLive) badgeClass += " live-pts";

  const badgeHtml = `<span class="${badgeClass}">${pts > 0 ? `+${pts} Pkt` : "0 Pkt"}${isLive ? " *" : ""}</span>`;

  return { isLive, effectiveRes, pts, statusHtml, badgeHtml };
}

function renderCardTeamsHtml(match, res) {
  const homeUnion = isUnionTeam(match.home) ? "union" : "";
  const awayUnion = isUnionTeam(match.away) ? "union" : "";
  const centerHtml = res
    ? `<span class="team-score ${homeUnion}">${res.home}</span><span class="vs">-</span><span class="team-score away-score ${awayUnion}">${res.away}</span>`
    : `<span class="vs">vs</span>`;

  return `
    <div class="teams">
      <div class="team ${homeUnion}">${escapeHtml(match.home)}</div>
      <div class="teams-center">${centerHtml}</div>
      <div class="team away-align ${awayUnion}">${escapeHtml(match.away)}</div>
    </div>
  `;
}

// ==================== MEINE TIPPS (FOKUS AUF NÄCHSTES SPIEL, OHNE HISTORIE) ====================
function renderMatches(showAllUpcoming = false) {
  const container = document.getElementById("matchesList");
  if (!container) return;

  if (MATCHES.length === 0) {
    container.innerHTML = `<div class="info-note">Noch kein Spielplan in der Datenbank hinterlegt. Ein Admin muss zuerst im Tab <strong>Admin</strong> mit OpenLigaDB synchronisieren.</div>`;
    return;
  }

  const activeOrUpcoming = MATCHES
    .filter((m) => {
      const res = officialResults[m.id];
      const isFinished = res && res.isLive !== true;
      return !isFinished;
    })
    .sort((a, b) => new Date(a.date) - new Date(b.date));

  const nextMatchIndex = activeOrUpcoming.findIndex((m) => !isMatchLocked(m.date));
  const sliceLimit = nextMatchIndex >= 0
    ? Math.max(nextMatchIndex + 6, 6)
    : 6;
  const visibleMatches = showAllUpcoming
    ? activeOrUpcoming
    : activeOrUpcoming.slice(0, sliceLimit);

  container.innerHTML = "";

  if (visibleMatches.length === 0) {
    container.innerHTML = `<div class="info-note">Aktuell stehen keine offenen Spiele mehr an.</div>`;
    return;
  }

  visibleMatches.forEach((m, idx) => {
    const isNextMatch = idx === nextMatchIndex;
    const locked = isMatchLocked(m.date);
    const tip = userTips[m.id] || { home: "", away: "" };
    const hasTip = tip.home !== "" && tip.away !== "";
    const res = officialResults[m.id];
    const state = getMatchLiveState(m, res, tip);

    let rivetClass = "rivet-status";
    if ((res || locked) && hasTip && state.pts > 0) rivetClass += " hit";
    else if (hasTip) rivetClass += " set";

    let bodyHtml = "";
    if (res || locked) {
      bodyHtml = `
        <div class="result-final">
          <div class="score">${state.effectiveRes.home} : ${state.effectiveRes.away}</div>
          <div class="yourtip">Dein Tipp: ${hasTip ? `${tip.home}:${tip.away}` : "–"}</div>
          ${state.badgeHtml}
        </div>
      `;
    } else {
      bodyHtml = `
        <div class="score-row">
          <input type="number" id="tip_${m.id}_h" min="0" max="20" value="${tip.home}" placeholder="–">
          <span class="colon">:</span>
          <input type="number" id="tip_${m.id}_a" min="0" max="20" value="${tip.away}" placeholder="–">
          <button type="button" class="tip-save-btn ${hasTip ? 'saved' : ''}" id="btn_tip_${m.id}"
            onclick="saveMatchTip('${m.id}')">${hasTip ? 'Gespeichert ✓' : 'Tippen'}</button>
        </div>
      `;
    }

    const label = document.createElement("div");
    label.className = "spieltag-label";
    label.textContent = isNextMatch
      ? `★ Nächstes Spiel · ${m.md}. Spieltag`
      : `${m.md}. Spieltag`;
    container.appendChild(label);

    const card = document.createElement("div");
    card.className = "plaque" + (isNextMatch ? " next-match-card" : "");
    card.innerHTML = `
      <span class="${rivetClass}"></span>
      <div class="meta">
        ${state.statusHtml}
      </div>
      ${renderCardTeamsHtml(m, res)}
      ${bodyHtml}
    `;
    container.appendChild(card);
  });

  if (!showAllUpcoming && activeOrUpcoming.length > visibleMatches.length) {
    const moreBtn = document.createElement("button");
    moreBtn.type = "button";
    moreBtn.className = "tip-save-btn";
    moreBtn.style.marginTop = "12px";
    moreBtn.style.width = "100%";
    moreBtn.textContent = `Weitere Spiele anzeigen (${activeOrUpcoming.length - visibleMatches.length} weitere)`;
    moreBtn.onclick = () => renderMatches(true);
    container.appendChild(moreBtn);
  }
}

// ==================== MONKEY TIPPS (ALLE TIPPS NACH ANPFIFF, INKL. HISTORIE) ====================
async function renderMonkeyTipps() {
  const container = document.getElementById("monkeyTippsList");
  if (!container) return;

  const lockedMatches = MATCHES
    .filter((m) => isMatchLocked(m.date))
    .sort((a, b) => b.md - a.md || new Date(b.date) - new Date(a.date));

  if (lockedMatches.length === 0) {
    container.innerHTML = `<div class="info-note">Noch keine Partien angepfiffen. Sobald ein Spiel läuft oder beendet ist, siehst du hier die Tipps aller Red Monkeys.</div>`;
    return;
  }

  container.innerHTML = `<div class="info-note">Lade Tipps der Mitspieler…</div>`;

  try {
    const profilesSnap = await db.ref("tippspiel/profiles").once("value");
    const profiles = profilesSnap.val() || allProfiles || {};
    const uids = Object.keys(profiles);

    const tipsByUid = {};
    await Promise.all(uids.map(async (uid) => {
      const snap = await db.ref("tippspiel/tips:" + uid).once("value");
      tipsByUid[uid] = snap.val() || {};
    }));

    container.innerHTML = "";

    lockedMatches.forEach((m) => {
      const res = officialResults[m.id];
      const headerState = getMatchLiveState(m, res, null, { hideFinishedMetaLabel: true });

      const label = document.createElement("div");
      label.className = "spieltag-label";
      label.textContent = `${m.md}. Spieltag`;
      container.appendChild(label);

      const playerRows = uids.map((uid) => {
        const name = profiles[uid]?.displayName || "Unbekannt";
        const tip = tipsByUid[uid]?.[m.id];
        const hasTip = tip && tip.home !== "" && tip.away !== "";
        const pState = getMatchLiveState(m, res, tip);
        return { uid, name, tip, hasTip, pState };
      }).sort((a, b) => b.pState.pts - a.pState.pts || a.name.localeCompare(b.name));

      const rowsHtml = playerRows.map((p) => `
        <div class="tipps-row ${p.uid === currentUser?.uid ? 'me' : ''}">
          <div class="tipps-name">${escapeHtml(p.name)}</div>
          <div class="tipps-val">${p.hasTip ? `${p.tip.home} : ${p.tip.away}` : "–"}</div>
          ${p.pState.badgeHtml}
        </div>
      `).join("");

      const card = document.createElement("div");
      card.className = "plaque";
      card.innerHTML = `
        <div class="meta">
          ${headerState.statusHtml}
        </div>
        ${renderCardTeamsHtml(m, res)}
        <div class="tipps-list">
          ${rowsHtml}
        </div>
      `;
      container.appendChild(card);
    });
  } catch (err) {
    console.error("Fehler bei Monkey Tipps:", err);
    container.innerHTML = `<div class="info-note" style="color:var(--red);">Fehler beim Laden: ${escapeHtml(err.message || "Unbekannt")}</div>`;
  }
}

// ==================== SONDERTIPPS ====================
async function loadUserSondertipps(uid) {
  const [pSnap, hrSnap, tsSnap] = await Promise.all([
    db.ref("tippspiel/sondertipp:" + uid).once("value"),
    db.ref("tippspiel/sondertipp_hr:" + uid).once("value"),
    db.ref("tippspiel/sondertipp_ts:" + uid).once("value")
  ]);
  if (pSnap.exists()) document.getElementById("sonderPlatz").value = pSnap.val();
  if (hrSnap.exists()) document.getElementById("sonderHinrunde").value = hrSnap.val();
  if (tsSnap.exists()) document.getElementById("sonderTorschuetze").value = tsSnap.val();
  applySonderLockUI();
}

async function saveSondertipp(prefix, inputId, btnId) {
  if (!currentUser || sonderLocked) return;
  const val = document.getElementById(inputId).value.trim();
  const btn = document.getElementById(btnId);
  if (!val) return;

  btn.textContent = "…";
  try {
    await db.ref(`tippspiel/${prefix}:${currentUser.uid}`).set(val);
    btn.className = "tip-save-btn saved";
    btn.textContent = "Gespeichert ✓";
  } catch (err) {
    btn.className = "tip-save-btn error";
    btn.textContent = "Gesperrt!";
    console.error(err);
  }
}

// ==================== PUNKTEBERECHNUNG & RANGLISTE ====================
function calculatePoints(tip, res) {
  const th = Number(tip.home), ta = Number(tip.away);
  const rh = Number(res.home), ra = Number(res.away);
  if (isNaN(th) || isNaN(ta) || isNaN(rh) || isNaN(ra)) return 0;

  if (th === rh && ta === ra) return 4;
  const tipDiff = th - ta;
  const resDiff = rh - ra;
  if (Math.sign(tipDiff) === Math.sign(resDiff)) {
    if (tipDiff === resDiff && tipDiff !== 0) return 3;
    return 2;
  }
  return 0;
}

function renderRelativeStandingsTable(md, standingsAtMd) {
  const tableEl = document.getElementById("pointsHistoryRelativeTable");
  if (!tableEl || !standingsAtMd.length) return;

  const leaderPts = standingsAtMd[0].cumPts;

  const rowsHtml = standingsAtMd.map((item, idx) => {
    const isMe = item.uid === currentUser?.uid;
    const diffToLeader = item.cumPts - leaderPts;
    const diffToPrev = idx === 0 ? 0 : item.cumPts - standingsAtMd[idx - 1].cumPts;

    const leadText = idx === 0
      ? `<span class="rel-gap-lead leader">Spitze</span>`
      : `<span class="rel-gap-lead gap">${diffToLeader} Pkt</span>`;

    const prevText = idx === 0
      ? `<span class="rel-gap-prev none">–</span>`
      : `<span class="rel-gap-prev">${diffToPrev === 0 ? "±0" : `${diffToPrev} Pkt`}</span>`;

    return `
      <div class="rel-row ${isMe ? 'me' : ''}">
        <div class="rel-pos">${idx + 1}.</div>
        <div class="rel-player">
          <span class="chart-swatch" style="background:${item.color};"></span>
          <span class="rel-player-name">${escapeHtml(item.name)}${isMe ? " (du)" : ""}</span>
          <span class="rel-total-hint">(${item.total} Ges.)</span>
        </div>
        <div class="rel-pts">${item.cumPts}${item.mdPts > 0 ? ` <small>+${item.mdPts}</small>` : ""}</div>
        ${leadText}
        ${prevText}
      </div>
    `;
  }).join("");

  tableEl.innerHTML = `
    <div class="rel-head">
      <div>#</div>
      <div>Tipper (${md}. SpT)</div>
      <div style="text-align:right;">SpT-Pkt</div>
      <div style="text-align:right;">Abstand 1.</div>
      <div style="text-align:right;">Zum Vord.</div>
    </div>
    ${rowsHtml}
  `;
}

function updateChartInspector(index) {
  const inspectorEl = document.getElementById("pointsHistoryInspector");
  const { matchdays, series } = lastChartState;
  if (!inspectorEl || !matchdays.length || !series.length) return;

  const idx = (index === null || index === undefined || index < 0 || index >= matchdays.length)
    ? matchdays.length - 1
    : index;
  lastChartState.selectedIndex = idx;

  const md = matchdays[idx];
  const standingsAtMd = series
    .map((s) => ({
      uid: s.uid,
      name: s.name,
      color: s.color,
      total: s.total,
      cumPts: s.values[idx] ?? 0,
      mdPts: s.mdValues[idx] ?? 0
    }))
    .sort((a, b) => b.cumPts - a.cumPts || b.mdPts - a.mdPts || a.name.localeCompare(b.name));

  const leader = standingsAtMd[0];
  const prevLeader = idx > 0
    ? series
      .map((s) => ({ uid: s.uid, name: s.name, cumPts: s.values[idx - 1] ?? 0 }))
      .sort((a, b) => b.cumPts - a.cumPts)[0]
    : null;

  const leaderChangeNote = (leader && prevLeader && prevLeader.uid !== leader.uid)
    ? `Führungswechsel: ${leader.name} übernimmt`
    : (leader ? `Spitze: ${leader.name} (${leader.cumPts})` : "");

  inspectorEl.innerHTML = `
    <div class="chart-inspector-title">
      <span>${md}. Spieltag (kumuliert)</span>
      <span class="chart-inspector-lead">${escapeHtml(leaderChangeNote)}</span>
    </div>
    <div class="chart-inspector-scores">
      ${standingsAtMd.map((item) => `
        <span class="chart-inspector-item" style="color:${item.uid === currentUser?.uid ? '#fca5a5' : 'var(--steel-line)'};">
          <span style="display:inline-block;width:7px;height:7px;border-radius:50%;background:${item.color};margin-right:4px;"></span>
          <strong>${escapeHtml(item.name)}</strong>: ${item.cumPts} Pkt${item.mdPts > 0 ? ` (+${item.mdPts})` : ""}
        </span>
      `).join("")}
    </div>
  `;

  document.querySelectorAll(".chart-md-btn").forEach((btn, bIdx) => {
    btn.classList.toggle("active", bIdx === idx);
  });

  renderRelativeStandingsTable(md, standingsAtMd);
}

function selectChartMatchday(index) {
  updateChartInspector(index);
}

function renderPointsHistoryChart(playerSeries, sortedMatches) {
  const card = document.getElementById("pointsHistoryCard");
  const chartEl = document.getElementById("pointsHistoryChart");
  const chipsEl = document.getElementById("pointsHistoryMdChips");
  const subEl = document.getElementById("pointsHistorySub");
  if (!card || !chartEl) return;

  const scoredMatches = sortedMatches.filter((m) => Boolean(officialResults[m.id]));
  const matchdays = [...new Set(scoredMatches.map((m) => m.md))].sort((a, b) => a - b);

  if (matchdays.length < 2 || playerSeries.length === 0) {
    card.style.display = "none";
    return;
  }

  card.style.display = "block";
  if (subEl) {
    subEl.textContent = `${matchdays[0]}.–${matchdays[matchdays.length - 1]}. SpT · ohne Sondertipps`;
  }

  const seriesWithPoints = playerSeries.map((p, idx) => {
    let running = 0;
    const mdValues = matchdays.map((md) => p.pointsByMd?.[md] || 0);
    const values = mdValues.map((pts) => {
      running += pts;
      return running;
    });
    return {
      ...p,
      color: CHART_COLORS[idx % CHART_COLORS.length],
      mdValues,
      values
    };
  });

  lastChartState = {
    matchdays,
    series: seriesWithPoints,
    selectedIndex: matchdays.length - 1
  };

  const maxPts = Math.max(6, ...seriesWithPoints.flatMap((s) => s.values));
  const width = 520;
  const height = 215;
  const padLeft = 36;
  const padRight = 54;
  const padTop = 18;
  const padBottom = 28;
  const plotW = width - padLeft - padRight;
  const plotH = height - padTop - padBottom;

  const xForIndex = (i) => {
    if (matchdays.length === 1) return padLeft + plotW / 2;
    return padLeft + (i / (matchdays.length - 1)) * plotW;
  };
  const yForValue = (v) => padTop + plotH - (v / maxPts) * plotH;

  const gridTicks = [0, Math.round(maxPts / 2), maxPts];
  const gridHtml = gridTicks.map((val) => {
    const y = yForValue(val);
    return `
      <line x1="${padLeft}" y1="${y}" x2="${width - padRight}" y2="${y}"
            stroke="rgba(242,238,227,0.14)" stroke-dasharray="3,3" stroke-width="1" />
      <text x="${padLeft - 7}" y="${y + 4}" text-anchor="end"
            font-family="IBM Plex Mono, monospace" font-size="10" fill="#A7B0B8">${val}</text>
    `;
  }).join("");

  const md17Index = matchdays.indexOf(17);
  const milestoneHtml = md17Index >= 0
    ? (() => {
      const x17 = xForIndex(md17Index);
      return `
          <line x1="${x17}" y1="${padTop - 4}" x2="${x17}" y2="${padTop + plotH}"
                stroke="#F59E0B" stroke-dasharray="2,3" stroke-width="1.2" opacity="0.8" />
          <text x="${x17 + 4}" y="${padTop + 8}"
                font-family="IBM Plex Mono, monospace" font-size="9" fill="#F59E0B">HR</text>
        `;
    })()
    : "";

  const leaderSeries = [...seriesWithPoints].sort((a, b) => b.values[b.values.length - 1] - a.values[a.values.length - 1])[0];
  let areaHtml = "";
  if (leaderSeries) {
    const baseY = yForValue(0).toFixed(1);
    const firstX = xForIndex(0).toFixed(1);
    const lastX = xForIndex(leaderSeries.values.length - 1).toFixed(1);
    const lineCoords = leaderSeries.values
      .map((v, i) => `${xForIndex(i).toFixed(1)},${yForValue(v).toFixed(1)}`)
      .join(" ");
    areaHtml = `
      <defs>
        <linearGradient id="leaderAreaGrad" x1="0" y1="0" x2="0" y2="1">
          <stop offset="0%" stop-color="${leaderSeries.color}" stop-opacity="0.24" />
          <stop offset="100%" stop-color="${leaderSeries.color}" stop-opacity="0.01" />
        </linearGradient>
      </defs>
      <polygon points="${firstX},${baseY} ${lineCoords} ${lastX},${baseY}" fill="url(#leaderAreaGrad)" />
    `;
  }

  const step = Math.max(1, Math.ceil(matchdays.length / 7));
  const xLabelsHtml = matchdays.map((md, i) => {
    if (i % step !== 0 && i !== matchdays.length - 1) return "";
    const x = xForIndex(i);
    return `
      <text x="${x}" y="${height - 7}" text-anchor="middle"
            font-family="IBM Plex Mono, monospace" font-size="10" fill="#A7B0B8">${md}</text>
    `;
  }).join("");

  const orderedForSvg = seriesWithPoints
    .slice()
    .sort((a, b) => (a.uid === currentUser?.uid ? 1 : 0) - (b.uid === currentUser?.uid ? 1 : 0));

  const linesHtml = orderedForSvg.map((s) => {
    const isMe = s.uid === currentUser?.uid;
    const ptsAttr = s.values.map((v, i) => `${xForIndex(i).toFixed(1)},${yForValue(v).toFixed(1)}`).join(" ");
    const lastIdx = s.values.length - 1;
    const lastVal = s.values[lastIdx];
    const lastX = xForIndex(lastIdx).toFixed(1);
    const lastY = yForValue(lastVal).toFixed(1);
    return `
      <polyline fill="none" stroke="${s.color}"
                stroke-width="${isMe ? 3 : 2}"
                stroke-opacity="${isMe ? 1 : 0.85}"
                stroke-linecap="round" stroke-linejoin="round"
                points="${ptsAttr}" />
      <circle cx="${lastX}" cy="${lastY}" r="${isMe ? 4.2 : 3}" fill="${s.color}" />
      <text x="${Number(lastX) + 7}" y="${Number(lastY) + 3.5}"
            font-family="IBM Plex Mono, monospace" font-size="10"
            font-weight="${isMe ? '700' : '500'}" fill="${isMe ? '#fff' : s.color}">${lastVal}</text>
    `;
  }).join("");

  const leadChangesHtml = [];
  for (let i = 1; i < matchdays.length; i++) {
    const prevTop = [...seriesWithPoints]
      .sort((a, b) => b.values[i - 1] - a.values[i - 1])[0];
    const currSorted = [...seriesWithPoints]
      .sort((a, b) => b.values[i] - a.values[i]);
    const currTop = currSorted[0];
    const isTiedAtTop = currSorted.length > 1 && currSorted[1].values[i] === currTop.values[i];

    if (prevTop && currTop && prevTop.uid !== currTop.uid && !isTiedAtTop) {
      const cx = xForIndex(i);
      const cy = yForValue(currTop.values[i]) - 9;
      leadChangesHtml.push(`
        <polygon points="${cx},${cy - 4} ${cx - 4},${cy + 2.5} ${cx + 4},${cy + 2.5}"
                 fill="#F59E0B" stroke="#16231A" stroke-width="0.8">
          <title>Führungswechsel: ${escapeHtml(currTop.name)} (${matchdays[i]}. SpT)</title>
        </polygon>
      `);
    }
  }

  const colW = matchdays.length > 1 ? plotW / (matchdays.length - 1) : plotW;
  const hitZonesHtml = matchdays.map((md, i) => {
    const centerX = xForIndex(i);
    const rectX = Math.max(padLeft, centerX - colW / 2);
    const rectW = Math.min(width - padRight - rectX, colW);
    return `
      <rect x="${rectX.toFixed(1)}" y="${padTop}" width="${Math.max(12, rectW).toFixed(1)}" height="${plotH}"
            fill="transparent" style="cursor:pointer;"
            onmouseenter="selectChartMatchday(${i})"
            onclick="selectChartMatchday(${i})">
        <title>${md}. Spieltag anzeigen</title>
      </rect>
    `;
  }).join("");

  chartEl.innerHTML = `
    <svg class="history-svg" viewBox="0 0 ${width} ${height}" role="img" aria-label="Spieltags-Verlauf über die Spieltage">
      ${gridHtml}
      ${milestoneHtml}
      ${areaHtml}
      ${xLabelsHtml}
      ${linesHtml}
      ${leadChangesHtml.join("")}
      ${hitZonesHtml}
    </svg>
  `;

  if (chipsEl) {
    chipsEl.innerHTML = matchdays.map((md, i) => `
      <button type="button" class="chart-md-btn ${i === matchdays.length - 1 ? 'active' : ''}"
              onclick="selectChartMatchday(${i})">${md}. SpT</button>
    `).join("");
  }

  updateChartInspector(matchdays.length - 1);
}

function renderSpecialCategories(rows) {
  const wrapper = document.getElementById("specialCategoriesCard");
  const grid = document.getElementById("specialCategoriesGrid");
  if (!wrapper || !grid) return;

  if (!rows || rows.length === 0) {
    wrapper.style.display = "none";
    return;
  }

  wrapper.style.display = "block";

  const categories = [
    {
      title: "Bester Home Tipper",
      unit: "Pkt",
      getValue: (r) => r.homePts,
      sortFn: (a, b) => b.homePts - a.homePts || b.homeExact - a.homeExact || b.total - a.total || a.name.localeCompare(b.name)
    },
    {
      title: "Bester Away Tipper",
      unit: "Pkt",
      getValue: (r) => r.awayPts,
      sortFn: (a, b) => b.awayPts - a.awayPts || b.awayExact - a.awayExact || b.total - a.total || a.name.localeCompare(b.name)
    },
    {
      title: "Bester Sonder Tipper",
      unit: "Pkt",
      getValue: (r) => r.sonderPts,
      sortFn: (a, b) => b.sonderPts - a.sonderPts || b.total - a.total || a.name.localeCompare(b.name)
    },
    {
      title: "Meisten Exakte Tipps",
      unit: "Exakt",
      getValue: (r) => r.exact,
      sortFn: (a, b) => b.exact - a.exact || b.total - a.total || a.name.localeCompare(b.name)
    }
  ];

  grid.innerHTML = categories.map((cat) => {
    const sorted = [...rows].sort(cat.sortFn);
    const leader = sorted[0];
    const leaderVal = cat.getValue(leader);
    const hunters = sorted.slice(1, 3);
    const isLeaderMe = leader.uid === currentUser?.uid;

    const huntersHtml = hunters.length > 0
      ? `
        <div class="cat-hunters-label">Jäger</div>
        ${hunters.map((h, i) => {
        const val = cat.getValue(h);
        const diff = val - leaderVal;
        const diffLabel = diff === 0 ? "±0" : `${diff}`;
        const isMe = h.uid === currentUser?.uid;
        return `
            <div class="cat-hunter-row ${isMe ? 'me' : ''}">
              <span class="cat-hunter-left">
                <span class="cat-hunter-rank">${i + 2}.</span>
                <span class="cat-hunter-name">${escapeHtml(h.name)}${isMe ? " (du)" : ""}</span>
              </span>
              <span class="cat-hunter-val">${val} (${diffLabel})</span>
            </div>
          `;
      }).join("")}
      `
      : "";

    return `
      <div class="cat-card">
        <div class="cat-title">${escapeHtml(cat.title)}</div>
        <div class="cat-leader">
          <div class="cat-leader-name ${isLeaderMe ? 'me' : ''}">${escapeHtml(leader.name)}${isLeaderMe ? " (du)" : ""}</div>
          <div class="cat-leader-val">${leaderVal} ${cat.unit}</div>
        </div>
        ${huntersHtml}
      </div>
    `;
  }).join("");
}

function renderOverallPodium(rows) {
  const container = document.getElementById("leaderboardBody");
  if (!container) return;

  if (!rows || rows.length === 0) {
    container.innerHTML = `<div class="board-empty">Noch keine Tipper registriert.</div>`;
    return;
  }

  const top3 = rows.slice(0, 3);
  const rest = rows.slice(3);
  const leaderTotal = rows[0].total;

  // Klassische Podium-Anordnung: Platz 2 links, Platz 1 erhöht in der Mitte, Platz 3 rechts
  const podiumOrder = [
    { entry: top3[1], rank: 2 },
    { entry: top3[0], rank: 1 },
    { entry: top3[2], rank: 3 }
  ];

  const podiumHtml = `
    <div class="podium-stage">
      ${podiumOrder.map(({ entry, rank }) => {
    if (!entry) return `<div></div>`;
    const isMe = entry.uid === currentUser?.uid;
    return `
          <div class="podium-slot">
            <div class="podium-player">
              <div class="podium-name ${isMe ? 'me' : ''}">${escapeHtml(entry.name)}${isMe ? " (du)" : ""}</div>
              <div class="podium-meta">${entry.exact} Exakt</div>
            </div>
            <div class="podium-step rank-${rank}">
              <div class="podium-rank">${rank}</div>
              <div class="podium-pts">${entry.total} Pkt</div>
            </div>
          </div>
        `;
  }).join("")}
    </div>
  `;

  const restHtml = rest.length > 0
    ? `
      <div class="rest-board">
        ${rest.map((r, i) => {
      const rank = i + 4;
      const isMe = r.uid === currentUser?.uid;
      const gap = r.total - leaderTotal;
      return `
            <div class="rest-row ${isMe ? 'me' : ''}">
              <div class="rest-rank">${rank}.</div>
              <div class="rest-name">${escapeHtml(r.name)}${isMe ? " (du)" : ""}</div>
              <div class="rest-exact">${r.exact} Ex.</div>
              <div class="rest-gap">${gap} Pkt</div>
              <div class="rest-pts">${r.total} Pkt</div>
            </div>
          `;
    }).join("")}
      </div>
    `
    : "";

  container.innerHTML = podiumHtml + restHtml;
}

async function renderLeaderboard() {
  const tbody = document.getElementById("leaderboardBody");
  if (!tbody) return;

  tbody.innerHTML = `<div class="board-empty">Lade Tabelle…</div>`;

  try {
    const [profilesSnap, resultsSnap, sPlatzSnap, sHrSnap, sTsSnap] = await Promise.all([
      db.ref("tippspiel/profiles").once("value"),
      db.ref("tippspiel/results").once("value"),
      db.ref("tippspiel/sonderergebnis").once("value"),
      db.ref("tippspiel/sonderergebnis_hr").once("value"),
      db.ref("tippspiel/sonderergebnis_ts").once("value")
    ]);

    const profiles = profilesSnap.val() || allProfiles || {};
    const results = resultsSnap.val() || officialResults || {};
    const sPlatz = sPlatzSnap.val();
    const sHr = sHrSnap.val();
    const sTs = (sTsSnap.val() || "").toString().trim().toLowerCase();

    const uids = Object.keys(profiles);
    if (uids.length === 0) {
      tbody.innerHTML = `<div class="board-empty">Noch keine Tipper registriert.</div>`;
      const chartCard = document.getElementById("pointsHistoryCard");
      if (chartCard) chartCard.style.display = "none";
      return;
    }

    const sortedMatches = [...MATCHES].sort((a, b) => a.md - b.md || new Date(a.date) - new Date(b.date));
    const matchById = Object.fromEntries(sortedMatches.map((m) => [m.id, m]));

    const rows = await Promise.all(uids.map(async (uid) => {
      const name = profiles[uid]?.displayName || "Unbekannt";
      const [tipsSnap, pSnap, hrSnap, tsSnap] = await Promise.all([
        db.ref("tippspiel/tips:" + uid).once("value"),
        db.ref("tippspiel/sondertipp:" + uid).once("value"),
        db.ref("tippspiel/sondertipp_hr:" + uid).once("value"),
        db.ref("tippspiel/sondertipp_ts:" + uid).once("value")
      ]);

      const tips = tipsSnap.val() || {};
      let exact = 0, total = 0;
      let homePts = 0, homeExact = 0;
      let awayPts = 0, awayExact = 0;
      let sonderPts = 0;
      const pointsByMd = {};

      Object.keys(results).forEach((mId) => {
        const res = results[mId];
        const tip = tips[mId];
        if (!res || !tip || tip.home === "" || tip.away === "") return;
        const pts = calculatePoints(tip, res);
        total += pts;
        if (pts === 4) exact++;

        const match = matchById[mId];
        if (match) {
          if (match.md) {
            pointsByMd[match.md] = (pointsByMd[match.md] || 0) + pts;
          }
          if (isUnionTeam(match.home)) {
            homePts += pts;
            if (pts === 4) homeExact++;
          } else if (isUnionTeam(match.away)) {
            awayPts += pts;
            if (pts === 4) awayExact++;
          }
        }
      });

      if (sPlatz && Number(pSnap.val()) === Number(sPlatz)) sonderPts += 10;
      if (sHr && Number(hrSnap.val()) === Number(sHr)) sonderPts += 8;
      if (sTs && (tsSnap.val() || "").toString().trim().toLowerCase() === sTs) sonderPts += 8;
      total += sonderPts;

      return { uid, name, exact, total, homePts, homeExact, awayPts, awayExact, sonderPts, pointsByMd };
    }));

    rows.sort((a, b) => b.total - a.total || b.exact - a.exact || a.name.localeCompare(b.name));

    tbody.innerHTML = rows.map((r, idx) => `
      <div class="board-row ${idx === 0 ? 'rank1' : ''}">
        <div class="rank">${idx + 1}</div>
        <div class="name ${r.uid === currentUser?.uid ? 'me' : ''}">${escapeHtml(r.name)}</div>
        <div class="hits">${r.exact}</div>
        <div class="pts">${r.total}</div>
      </div>
    `).join("");

    // 1. Oben: Dynamischer Spieltags-Verlauf + relative Spieltagstabelle
    renderPointsHistoryChart(rows, sortedMatches);

    // 2. Mitte: Spezialwertungen & Jäger
    renderSpecialCategories(rows);

    // 3. Unten: Siegertreppchen (Top 3) + kompakte restliche Plätze ab Rang 4
    renderOverallPodium(rows);
  } catch (err) {
    console.error("Fehler beim Laden der Tabelle:", err);
    tbody.innerHTML = `<div class="board-empty" style="color:var(--red);">Fehler beim Laden der Tabelle: ${escapeHtml(err.message || err.code || "Unbekannt")}</div>`;
  }
}

// ==================== ADMIN BEREICH ====================
function renderAdminMatches() {
  const container = document.getElementById("adminMatchesList");
  if (!container || !isAdmin) return;

  container.innerHTML = `
    <div class="plaque" style="margin-bottom: 16px;">
      <div style="display:flex; align-items:center; justify-content:space-between; gap:10px; flex-wrap:wrap;">
        <div>
          <strong>OpenLigaDB Sync</strong>
          <div style="font-size:12px; color:var(--steel);">Aktualisiert Spielplan, Anstoßzeiten &amp; fertige Ergebnisse in Firebase.</div>
          <div id="adminLastSyncTime" style="font-family:'IBM Plex Mono',monospace; font-size:11px; color:var(--iron-soft); margin-top:4px;">Letzter Sync: wird geladen…</div>
        </div>
        <button type="button" class="tip-save-btn" onclick="syncOpenLigaToFirebase(this)">
          ↻ Sync starten
        </button>
      </div>
      <div id="adminSyncStatus" style="font-family:'IBM Plex Mono',monospace; font-size:11px; margin-top:8px;"></div>
    </div>
  `;
  updateSyncStatusUI();
  loadLastSyncTimestamp();

  MATCHES.forEach((m) => {
    const res = officialResults[m.id] || { home: "", away: "" };
    const card = document.createElement("div");
    card.className = "res-plaque";
    card.innerHTML = `
      <div class="teams">
        ${m.md}. SpT ·
        <span class="${isUnionTeam(m.home) ? 'u' : ''}">${escapeHtml(m.home)}</span> :
        <span class="${isUnionTeam(m.away) ? 'u' : ''}">${escapeHtml(m.away)}</span>
      </div>
      <div class="res-row">
        <input type="number" id="adm_${m.id}_h" min="0" max="20" value="${res.home}" placeholder="–">
        <span>:</span>
        <input type="number" id="adm_${m.id}_a" min="0" max="20" value="${res.away}" placeholder="–">
        <button type="button" onclick="saveAdminResult('${m.id}')">Speichern</button>
      </div>
    `;
    container.appendChild(card);
  });
}

async function saveAdminResult(matchId) {
  if (!isAdmin) return;
  const h = document.getElementById(`adm_${matchId}_h`).value;
  const a = document.getElementById(`adm_${matchId}_a`).value;
  if (h === "" || a === "") {
    await db.ref("tippspiel/results/" + matchId).remove();
  } else {
    await db.ref("tippspiel/results/" + matchId).set({
      home: parseInt(h, 10),
      away: parseInt(a, 10)
    });
  }
  alert("Ergebnis gespeichert!");
}

async function loadAdminSonderResults() {
  const [p, hr, ts] = await Promise.all([
    db.ref("tippspiel/sonderergebnis").once("value"),
    db.ref("tippspiel/sonderergebnis_hr").once("value"),
    db.ref("tippspiel/sonderergebnis_ts").once("value")
  ]);
  if (p.exists()) document.getElementById("adminSonderPlatz").value = p.val();
  if (hr.exists()) document.getElementById("adminSonderHinrunde").value = hr.val();
  if (ts.exists()) document.getElementById("adminSonderTorschuetze").value = ts.val();
}

async function saveAdminSonder(nodeName, inputId, asNumber) {
  if (!isAdmin) return;
  const raw = document.getElementById(inputId).value.trim();
  if (!raw) return;
  await db.ref("tippspiel/" + nodeName).set(asNumber ? Number(raw) : raw);
  alert("Sonderergebnis gespeichert!");
}

function escapeHtml(str) {
  return String(str).replace(/[&<>"']/g, (c) => ({
    "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;"
  }[c]));
}