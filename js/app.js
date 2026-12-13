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

    // 1. Spielplan als Objekt (Key = Match-ID) + kickoffMs für Server-Side Lock aufbereiten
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

    // 2. Laufende Live-Stände & beendete Ergebnisse aufbereiten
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

    // 3. In Firebase speichern
    await db.ref("tippspiel/matches").set(matchesMap);
    await db.ref("tippspiel/results").set(mergedResults);
    await db.ref("tippspiel/openligaLastSync").set(nowStamp);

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
  // Admin-Steuerung aktualisieren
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

  // Spieler-Inputs im Tab "Sonder" sperren oder freigeben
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
      updatedAt: nowStamp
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
  if (USE_LOCAL_JSON) {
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
      updatedAt: nowStamp
    });
  }
  document.getElementById("headerDisplayName").textContent = currentDisplayName;

  // Spielplan ausschließlich aus Firebase DB lesen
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

  // Sondertipp-Sperrstatus überwachen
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
      updatedAt: nowStamp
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

// Tracks old matchdays the user manually clicked open so Firebase updates don't re-collapse them
const manuallyExpandedMatchdays = new Set();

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

  // 1. Header-Status (Live-Pille vs. Endstand vs. Anstoßzeit)
  const dateStr = new Date(match.date).toLocaleString("de-DE", {
    weekday: "short", day: "2-digit", month: "2-digit", hour: "2-digit", minute: "2-digit"
  });
  const statusHtml = res
    ? (isLive
      ? `<span class="live-pill"><span class="live-dot"></span>LIVE · ${res.home} : ${res.away}</span>`
      : (hideFinishedMetaLabel ? "" : `<span>Endstand: ${res.home} : ${res.away}</span>`))
    : `<span>Anstoß · ${dateStr} Uhr</span>`;

  // 2. Punkte-Badge (inkl. gestrichelter Optik bei Live-Stand)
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

// ==================== SPIELE & TIPPABGABE ====================
function renderMatches() {
  const container = document.getElementById("matchesList");
  if (!container) return;

  if (MATCHES.length === 0) {
    container.innerHTML = `<div class="info-note">Noch kein Spielplan in der Datenbank hinterlegt. Ein Admin muss zuerst im Tab <strong>Admin</strong> mit OpenLigaDB synchronisieren.</div>`;
    return;
  }

  container.innerHTML = "";

  MATCHES.forEach((m) => {
    const locked = isMatchLocked(m.date);
    const tip = userTips[m.id] || { home: "", away: "" };
    const hasTip = tip.home !== "" && tip.away !== "";
    const res = officialResults[m.id];
    const state = getMatchLiveState(m, res, tip);
    const isFinished = res && res.isLive !== true;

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

    const cardHtml = `
      <div class="plaque">
        <span class="${rivetClass}"></span>
        <div class="meta">
          ${state.statusHtml}
        </div>
        ${renderCardTeamsHtml(m, null)}
        ${bodyHtml}
      </div>
    `;

    // Beendete Spiele kompakt in <details> einklappen
    if (isFinished) {
      const details = document.createElement("details");
      details.className = "past-matchday-details";
      if (manuallyExpandedMatchdays.has(m.id)) {
        details.open = true;
      }

      details.addEventListener("toggle", () => {
        if (details.open) manuallyExpandedMatchdays.add(m.id);
        else manuallyExpandedMatchdays.delete(m.id);
      });

      details.innerHTML = `
        <summary class="past-matchday-summary">
          <div class="past-summary-left">
            <span class="past-summary-chevron">▶</span>
            <span>${m.md}. SpT · ${escapeHtml(m.home)} vs ${escapeHtml(m.away)}</span>
          </div>
          <div class="past-summary-right">
            <span>${res.home}:${res.away}</span>
            ${state.badgeHtml}
          </div>
        </summary>
        ${cardHtml}
      `;
      container.appendChild(details);
    } else {
      // Laufende (Live) & kommende Spiele direkt offen anzeigen
      const label = document.createElement("div");
      label.className = "spieltag-label";
      label.textContent = `${m.md}. Spieltag`;
      container.appendChild(label);

      const wrapper = document.createElement("div");
      wrapper.innerHTML = cardHtml;
      container.appendChild(wrapper.firstElementChild);
    }
  });
}

// ==================== MONKEY TIPPS (ALLE TIPPS NACH ANPFIFF) ====================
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

async function renderLeaderboard() {
  const tbody = document.getElementById("leaderboardBody");
  if (!tbody) return;

  tbody.innerHTML = `<div class="board-empty">Lade Tabelle…</div>`;

  try {
    // 1. Profile, Ergebnisse und Sonderergebnisse parallel laden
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
      return;
    }

    // 2. Tipps und Sondertipps pro registriertem Spieler laden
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

      Object.keys(results).forEach((mId) => {
        const res = results[mId];
        const tip = tips[mId];
        if (!res || !tip || tip.home === "" || tip.away === "") return;
        const pts = calculatePoints(tip, res);
        total += pts;
        if (pts === 4) exact++;
      });

      if (sPlatz && Number(pSnap.val()) === Number(sPlatz)) total += 10;
      if (sHr && Number(hrSnap.val()) === Number(sHr)) total += 8;
      if (sTs && (tsSnap.val() || "").toString().trim().toLowerCase() === sTs) total += 8;

      return { uid, name, exact, total };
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
        <span class="${isUnionTeam(m.home) ? 'u' : ''}">${m.home}</span> :
        <span class="${isUnionTeam(m.away) ? 'u' : ''}">${m.away}</span>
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
  return str.replace(/[&<>"']/g, (c) => ({
    "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;"
  }[c]));
}
