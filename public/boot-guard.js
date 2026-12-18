// Loaded by index.html as a classic script BEFORE the app (kept external so the Content-Security-Policy needs no inline-script exception).
// Start-up guard: if the app has not drawn anything a few seconds after load, do not leave a blank page.
// 1) stale browser cache (old + new JS modules mixed up): refresh the loaded files once and reload;
// 2) otherwise say what is wrong (Firebase libraries blocked/offline, or the local emulators not running).
(function () {
    var timer = setTimeout(check, 4000);
    function drawn() { var n = document.getElementById('nav'), a = document.getElementById('app'); return (n && n.children.length > 0) || (a && a.querySelector(':scope > :not(noscript)')); }
    function show(text) {
        var a = document.getElementById('app'); if (!a) return;
        var p = document.createElement('p'); p.className = 'alert error'; p.setAttribute('role', 'alert'); p.textContent = text; a.replaceChildren(p);
    }
    function check() {
        if (drawn()) { try { sessionStorage.removeItem('bootRetry'); } catch (e) {} return; }
        if (typeof firebase === 'undefined') return show('Firebase kütüphaneleri yüklenemedi. İnternet bağlantınızı kontrol edip sayfayı yenileyin.');
        var tried = false; try { tried = sessionStorage.getItem('bootRetry'); } catch (e) {}
        if (!tried) {
            try { sessionStorage.setItem('bootRetry', '1'); } catch (e) {}
            var urls = performance.getEntriesByType('resource').map(function (r) { return r.name; })
                .filter(function (u) { return u.indexOf(location.origin) === 0 && /\/(js|css)\//.test(u); });
            urls.push(location.origin + '/js/main.js', location.href.split('#')[0]);
            Promise.all(urls.map(function (u) { return fetch(u, { cache: 'reload' }).catch(function () {}); })).then(function () { location.reload(); });
            return;
        }
        show('Sayfa yüklenemedi. Ctrl+F5 ile yenileyin. Sorun sürerse yerel Emulator\'ün çalıştığından emin olun (npm run emulators).');
    }
    window.addEventListener('error', function () { clearTimeout(timer); timer = setTimeout(check, 1000); });
})();
