// Importation des scripts Firebase (Version Compat pour Service Worker)
importScripts('https://www.gstatic.com/firebasejs/10.8.0/firebase-app-compat.js');
importScripts('https://www.gstatic.com/firebasejs/10.8.0/firebase-messaging-compat.js');

// Configuration Firebase de votre projet
const firebaseConfig = {
    apiKey: "AIzaSyBTujsGZneEGx1_V27zgRNf9-qM9zFFHQA",
    authDomain: "ppcestapunta64500.firebaseapp.com",
    projectId: "ppcestapunta64500",
    storageBucket: "ppcestapunta64500.firebasestorage.app",
    messagingSenderId: "80945272911",
    appId: "1:80945272911:web:154437e054b190e7ebb23a",
    measurementId: "G-SCYGWMW7VF"
};

// Initialisation de Firebase dans le Service Worker
firebase.initializeApp(firebaseConfig);
const messaging = firebase.messaging();

// --- GESTION DU STOCKAGE LOCAL DU BADGE (IndexedDB) ---
async function openBadgeDB() {
    return new Promise((resolve, reject) => {
        const req = indexedDB.open('BadgeStore', 1);
        req.onupgradeneeded = () => req.result.createObjectStore('badge');
        req.onsuccess = () => resolve(req.result);
        req.onerror = () => reject(req.error);
    });
}

async function getBadgeCount() {
    try {
        const db = await openBadgeDB();
        return new Promise((resolve) => {
            const tx = db.transaction('badge', 'readonly');
            const req = tx.objectStore('badge').get('count');
            req.onsuccess = () => resolve(req.result || 0);
            req.onerror = () => resolve(0);
        });
    } catch (e) {
        return 0;
    }
}

async function saveBadgeCount(val) {
    try {
        const db = await openBadgeDB();
        return new Promise((resolve) => {
            const tx = db.transaction('badge', 'readwrite');
            tx.objectStore('badge').put(val, 'count');
            tx.oncomplete = () => resolve();
        });
    } catch (e) {}
}

async function incrementerBadge() {
    if ('setAppBadge' in navigator) {
        try {
            let count = await getBadgeCount();
            count += 1;
            await saveBadgeCount(count);
            await navigator.setAppBadge(count);
        } catch (e) {
            // Fallback si le compteur précis échoue : affiche au moins une pastille
            navigator.setAppBadge(1);
        }
    }
}

// --- RÉCEPTION DES NOTIFICATIONS EN ARRIÈRE-PLAN (APPLI FERMÉE) ---
messaging.onBackgroundMessage(async (payload) => {
    console.log('[firebase-messaging-sw.js] Message reçu en arrière-plan :', payload);

    // 1. Incrémente le compteur et allume la pastille sur l'icône
    await incrementerBadge();

    // 2. Affiche la notification push native
    const data = payload.data || {};
    const notificationTitle = payload.notification?.title || data.title || "Pôle Performance";
    const notificationOptions = {
        body: payload.notification?.body || data.body || "Nouvelle connexion détectée",
        icon: './pole.png',
        badge: './pole.png',
        tag: data.tag || ('connexion-' + Date.now()),
        renotify: true,
        vibrate: [200, 100, 200],
        data: {
            url: data.url || './connexions.html'
        }
    };

    return self.registration.showNotification(notificationTitle, notificationOptions);
});

// --- GESTION DU CLIC SUR LA NOTIFICATION ---
self.addEventListener('notificationclick', (event) => {
    event.notification.close();

    // Récupère l'URL cible transmise dans les données de la notification ou ouvre connexions.html par défaut
    const targetUrl = event.notification.data?.url || './connexions.html';
    const cleanTarget = targetUrl.replace(/^\.\//, '');

    event.waitUntil(
        clients.matchAll({ type: 'window', includeUncontrolled: true }).then((windowClients) => {
            for (const client of windowClients) {
                if (client.url.includes(cleanTarget) && 'focus' in client) {
                    return client.focus();
                }
            }
            if (clients.openWindow) {
                return clients.openWindow(targetUrl);
            }
        })
    );
});
```[cite: 3]

---

### 2. `functions/index.js` (complet)

```javascript
const { onDocumentCreated } = require("firebase-functions/v2/firestore");
const { initializeApp } = require("firebase-admin/app");
const { getFirestore } = require("firebase-admin/firestore");
const { getMessaging } = require("firebase-admin/messaging");

initializeApp();
const db = getFirestore();
const messaging = getMessaging();

function normaliserRole(role) {
  return String(role || "")
    .toLowerCase()
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .replace(/[^a-z0-9]/g, "")
    .trim();
}

exports.notifierConnexionAdmin = onDocumentCreated(
  { document: "connexions/{connId}", region: "europe-west1" },
  async (event) => {
    const snap = event.data;
    if (!snap) return;

    const data = snap.data() || {};

    // Ne pas déclencher d'alerte si c'est un compte admin qui se connecte
    if (["admin", "administrateur", "admi"].includes(normaliserRole(data.role))) {
      return;
    }

    // Récupérer les fcmToken de tous les comptes admin
    const usersSnap = await db.collection("users").get();
    const tokens = [];

    usersSnap.forEach((doc) => {
      const u = doc.data() || {};
      const roles = Array.isArray(u.role) ? u.role : [u.role];
      const isAdmin = roles.some((r) =>
        ["admin", "administrateur", "admi"].includes(normaliserRole(r))
      );

      if (isAdmin && typeof u.fcmToken === "string" && u.fcmToken.trim()) {
        tokens.push(u.fcmToken.trim());
      }
    });

    const uniqueTokens = [...new Set(tokens)];
    if (uniqueTokens.length === 0) return;

    const identifiant =
      [data.prenom, data.nom].filter(Boolean).join(" ").trim() ||
      data.email ||
      "Un membre";

    const response = await messaging.sendEachForMulticast({
      tokens: uniqueTokens,
      data: {
        title: "📈 Nouvelle connexion",
        body: `${identifiant} vient de se connecter.`,
        url: "./connexions.html",
        tag: `connexion-${event.params.connId}`
      },
      webpush: {
        headers: {
          Urgency: "high"
        }
      }
    });

    // Nettoyer les tokens expirés ou invalides
    for (let i = 0; i < response.responses.length; i++) {
      const res = response.responses[i];
      if (!res.success) {
        const code = res.error && res.error.code;
        if (
          code === "messaging/registration-token-not-registered" ||
          code === "messaging/invalid-registration-token"
        ) {
          const badToken = uniqueTokens[i];
          const snapBad = await db.collection("users").where("fcmToken", "==", badToken).get();
          for (const d of snapBad.docs) {
            await d.ref.update({ fcmToken: null });
          }
        }
      }
    }
  }
);
