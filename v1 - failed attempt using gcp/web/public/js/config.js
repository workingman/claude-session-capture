// Firebase configuration — replace with values from Firebase console
// Firebase Console > Project Settings > General > Your apps > Web app
window.FIREBASE_CONFIG = {
  apiKey: "AIzaSyDUW6pEFjp60I3jfhGSQ7LR6KNZ_9diVDk",
  authDomain: "gwr-gdocs.firebaseapp.com",
  projectId: "gwr-gdocs",
  storageBucket: "gwr-gdocs.firebasestorage.app",
  messagingSenderId: "236236460076",
  appId: "1:236236460076:web:1d4d98cf19c8eb2b968189",
  measurementId: "G-510QQJ7GK8",
};

// OAuth client for CLI setup (the one created in GCP console for session capture)
window.SESSION_CAPTURE_CONFIG = {
  oauthClientId: "236236460076-g0m5lsj1dqi8ohvn1kngi6r05uqqnp82.apps.googleusercontent.com",
  ingestUrl: "https://northamerica-northeast1-gwr-gdocs.cloudfunctions.net/session-ingest",
  workspaceDomain: "senseandmotion.co",
};
