/* App instalável: service worker e convite para instalar (Android) / instrução (iPhone). */
(function () {
  if ('serviceWorker' in navigator) window.addEventListener('load', function () { navigator.serviceWorker.register('/sw.js').catch(function () {}); });
  var instalado = matchMedia('(display-mode: standalone)').matches || navigator.standalone;
  var visto = function () { try { return localStorage.getItem('ppInstalar') === '0'; } catch (e) { return false; } };
  var fechar = function (b) { b.remove(); try { localStorage.setItem('ppInstalar', '0'); } catch (e) {} };
  function faixa(html, acao) {
    if (instalado || visto() || document.getElementById('ppInst')) return;
    var b = document.createElement('div'); b.id = 'ppInst';
    b.style.cssText = 'position:fixed;left:10px;right:10px;bottom:calc(68px + env(safe-area-inset-bottom,0px));z-index:5000;background:#0f172a;color:#fff;border:1px solid #c6ad62;border-radius:12px;padding:10px 12px;display:flex;gap:10px;align-items:center;font:14px system-ui,sans-serif;box-shadow:0 6px 20px #0006;max-width:520px;margin:0 auto';
    b.innerHTML = '<img src="/icones/192.png" alt="" width="36" height="36" style="border-radius:8px"><div style="flex:1">' + html + '</div>' +
      (acao ? '<button type="button" style="background:#c6ad62;color:#0f172a;border:0;border-radius:8px;padding:8px 12px;font-weight:800">Instalar</button>' : '') +
      '<button type="button" aria-label="Fechar" style="background:none;border:0;color:#fff;font-size:18px">✕</button>';
    var bt = b.querySelectorAll('button');
    if (acao) bt[0].onclick = function () { acao(); fechar(b); };
    bt[bt.length - 1].onclick = function () { fechar(b); };
    document.body.appendChild(b);
  }
  window.addEventListener('beforeinstallprompt', function (e) { e.preventDefault(); var ev = e;
    setTimeout(function () { faixa('<b>Instale o app</b><br><small>Abre direto da tela inicial, em tela cheia.</small>', function () { ev.prompt(); }); }, 4000); });
  window.addEventListener('load', function () {
    if (/iphone|ipad|ipod/i.test(navigator.userAgent) && !instalado)
      setTimeout(function () { faixa('<b>Instale o app no iPhone</b><br><small>Toque em <b>Compartilhar</b> ⬆ e depois em <b>Adicionar à Tela de Início</b>.</small>'); }, 4000);
  });
})();
