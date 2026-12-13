// ==================== LOKALER TESTMODUS (?local=1) ====================
const USE_LOCAL_JSON = new URLSearchParams(window.location.search).get("local") === "1";
const LOCAL_STORAGE_KEY = "rm_tippspiel_local_json_v1";

function createLocalJsonBackend() {
  let state = {};
  const listeners = new Map();

  function getByPath(path) {
    if (!path || path === "tippspiel") return state;
    const clean = path.replace(/^tippspiel\//, "");
    const parts = clean.split("/").filter(Boolean);
    let cur = state;
    for (const p of parts) {
      if (cur == null || typeof cur !== "object") return null;
      cur = cur[p];
    }
    return cur === undefined ? null : structuredClone(cur);
  }

  function notifyListeners(changedPath) {
    for (const [registeredPath, callbacks] of listeners.entries()) {
      if (
        changedPath === registeredPath ||
        changedPath.startsWith(registeredPath + "/") ||
        registeredPath.startsWith(changedPath + "/")
      ) {
        const val = getByPath(registeredPath);
        callbacks.forEach((cb) => cb({ val: () => val, exists: () => val != null }));
      }
    }
  }

  function setByPath(path, value) {
    const clean = path.replace(/^tippspiel\//, "");
    const parts = clean.split("/").filter(Boolean);
    if (parts.length === 0) {
      state = value || {};
    } else {
      let cur = state;
      for (let i = 0; i < parts.length - 1; i++) {
        if (!cur[parts[i]] || typeof cur[parts[i]] !== "object") cur[parts[i]] = {};
        cur = cur[parts[i]];
      }
      if (value === null || value === undefined) {
        delete cur[parts[parts.length - 1]];
      } else {
        cur[parts[parts.length - 1]] = value;
      }
    }
    localStorage.setItem(LOCAL_STORAGE_KEY, JSON.stringify(state));
    notifyListeners(clean);
  }

  const readyPromise = (async () => {
    const saved = localStorage.getItem(LOCAL_STORAGE_KEY);
    if (saved) {
      state = JSON.parse(saved);
      return;
    }
    try {
      const resp = await fetch("./local-db.json");
      if (resp.ok) {
        state = await resp.json();
      }
    } catch (_) {
      // Falls keine local-db.json vorhanden ist, mit leerem Grundgerüst starten
    }
    state = {
      matches: {},
      results: {},
      profiles: {
        "local-admin": { displayName: "Eiserner Ulf (Lokal)" }
      },
      sonderLocked: false,
      ...(state || {})
    };
    localStorage.setItem(LOCAL_STORAGE_KEY, JSON.stringify(state));
  })();

  const localUser = {
    uid: "local-admin",
    email: "lokal@redmonkeys.test",
    displayName: "Eiserner Ulf (Lokal)",
    async updateProfile({ displayName }) {
      this.displayName = displayName;
    }
  };

  const db = {
    ref(path = "") {
      return {
        async once() {
          await readyPromise;
          const val = getByPath(path);
          return { val: () => val, exists: () => val != null };
        },
        on(eventType, cb) {
          readyPromise.then(() => {
            if (!listeners.has(path)) listeners.set(path, []);
            listeners.get(path).push(cb);
            const val = getByPath(path);
            cb({ val: () => val, exists: () => val != null });
          });
        },
        async set(val) {
          await readyPromise;
          setByPath(path, val);
        },
        async update(updates) {
          await readyPromise;
          for (const [k, v] of Object.entries(updates || {})) {
            setByPath(k, v);
          }
        },
        async remove() {
          await readyPromise;
          setByPath(path, null);
        }
      };
    }
  };

  const auth = {
    currentUser: localUser,
    onAuthStateChanged(cb) {
      readyPromise.then(() => cb(localUser));
      return () => { };
    },
    async signOut() {
      localStorage.removeItem(LOCAL_STORAGE_KEY);
      window.location.reload();
    }
  };

  return { auth, db };
}

// ==================== FIREBASE KONFIGURATION ====================
const firebaseConfig = {
  apiKey: "AIzaSyBgE-ZFdK-_Glq4uZzR8UJsHCX5otwqWOI",
  authDomain: "red-monkeys-tippspiel.firebaseapp.com",
  databaseURL: "https://red-monkeys-tippspiel-default-rtdb.europe-west1.firebasedatabase.app",
  projectId: "red-monkeys-tippspiel"
};

let auth, db, nowStamp;

if (USE_LOCAL_JSON) {
  const localBackend = createLocalJsonBackend();
  auth = localBackend.auth;
  db = localBackend.db;
  nowStamp = Date.now();
} else {
  firebase.initializeApp(firebaseConfig);
  auth = firebase.auth();
  db = firebase.database();
  nowStamp = firebase.database.ServerValue.TIMESTAMP;
}
