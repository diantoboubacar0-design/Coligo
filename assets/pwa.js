/* ColiGo PWA installation and service-worker registration. */
(() => {
  if (!('serviceWorker' in navigator)) return;

  const workerUrl = new URL('./firebase-messaging-sw.js', document.baseURI);
  const appScope = new URL('./', document.baseURI).pathname;
  navigator.serviceWorker.register(workerUrl, {
    scope: appScope,
    updateViaCache: 'none'
  }).catch((error) => {
    console.warn('ColiGo: impossible d’enregistrer le service worker.', error);
  });

  const installButton = document.getElementById('coligo-install-app');
  if (!installButton) return;

  let installPrompt = null;
  const isIos = /iphone|ipad|ipod/i.test(navigator.userAgent);
  const isStandalone = window.matchMedia('(display-mode: standalone)').matches || window.navigator.standalone === true;

  if (isStandalone) {
    installButton.hidden = true;
    return;
  }

  if (isIos) {
    installButton.hidden = false;
    installButton.addEventListener('click', () => {
      window.alert('Pour installer ColiGo sur iPhone/iPad : ouvrez cette page dans Safari, touchez Partager, puis « Sur l’écran d’accueil » et enfin Ajouter.');
    });
  }

  window.addEventListener('beforeinstallprompt', (event) => {
    event.preventDefault();
    installPrompt = event;
    installButton.hidden = false;
  });

  installButton.addEventListener('click', async () => {
    if (!installPrompt) return;
    installPrompt.prompt();
    await installPrompt.userChoice;
    installPrompt = null;
    installButton.hidden = true;
  });

  window.addEventListener('appinstalled', () => {
    installPrompt = null;
    installButton.hidden = true;
  });
})();