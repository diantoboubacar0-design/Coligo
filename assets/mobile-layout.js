/* Detect a phone/tablet's physical screen even when Android Chrome requests a desktop site. */
(function () {
  try {
    var screenInfo = window.screen || {};
    var width = Number(screenInfo.width) || 0;
    var height = Number(screenInfo.height) || 0;
    var touchPointer = window.matchMedia && window.matchMedia('(pointer: coarse)').matches;
    var mobileUA = /Android|iPhone|iPad|iPod|Mobile/i.test(navigator.userAgent || '');
    var compactHardware = (width > 0 && width <= 900) || (width > 0 && height > 0 && Math.min(width, height) <= 600);
    if (mobileUA || compactHardware || touchPointer) {
      document.documentElement.classList.add('coligo-mobile-device');
    }
  } catch (_) {}
})();