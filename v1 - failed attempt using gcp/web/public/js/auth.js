// Firebase Auth module
window.Auth = (function () {
  firebase.initializeApp(window.FIREBASE_CONFIG);
  const auth = firebase.auth();
  const provider = new firebase.auth.GoogleAuthProvider();
  provider.setCustomParameters({ hd: window.SESSION_CAPTURE_CONFIG.workspaceDomain });

  let currentUser = null;
  const listeners = [];

  auth.onAuthStateChanged(function (user) {
    if (user && !user.email.endsWith("@" + window.SESSION_CAPTURE_CONFIG.workspaceDomain)) {
      auth.signOut();
      return;
    }
    currentUser = user;
    listeners.forEach(function (fn) { fn(user); });
  });

  return {
    signIn: function () { return auth.signInWithPopup(provider); },
    signOut: function () { return auth.signOut(); },
    onAuthChange: function (fn) {
      listeners.push(fn);
      if (currentUser !== undefined) fn(currentUser);
    },
    getUser: function () { return currentUser; },
  };
})();
