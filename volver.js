// Buscaflor · botones para ir de una aplicación a otra (30-12-2026, Javier)
// Lo cargan Pedidos, Reparto, Mermas, Stock y Equipo (buscaflor-rrhh, desde /buscaflor-agente/volver.js).
//   <script src="volver.js?v=1" data-app="pedidos"></script>  dentro de <body>, después de acceso.js
// - Página abierta suelta: barra con las aplicaciones que puede ver la cuenta (a la izquierda en el ordenador, arriba en el móvil).
// - Dentro de app.html no sale nada, porque ya tiene su barra. Solo Stock, que no tiene pestaña, enseña «Volver a Pedidos».
(function(){
  var yo = document.currentScript.getAttribute('data-app'), BASE = '/buscaflor-agente/';
  if (location.pathname.indexOf(BASE) !== 0 && location.pathname.indexOf('/buscaflor-rrhh/') !== 0) BASE = './';
  var suelta = true; try { suelta = window.top === window.self; } catch(e){ suelta = false; }
  // p: permiso de acceso.js que hace falta (los mismos que usa app.html)
  var APPS = [
    { k:'dashboard', n:'Resumen', u:BASE+'dashboard.html', p:'resumen', i:'<path d="M3 3v18h18"/><path d="M7 15l4-4 3 3 6-6"/>' },
    { k:'pedidos', n:'Pedidos', u:BASE+'pedidos.html', p:'pedidos', i:'<path d="M9 5H7a2 2 0 0 0-2 2v12a2 2 0 0 0 2 2h10a2 2 0 0 0 2-2V7a2 2 0 0 0-2-2h-2"/><rect x="9" y="3" width="6" height="4" rx="1"/><path d="M9 12h6M9 16h4"/>' },
    { k:'reparto', n:'Reparto', u:BASE+'reparto.html', p:'reparto', i:'<rect x="1" y="6" width="14" height="11" rx="1"/><path d="M15 9h4l3 4v4h-7"/><circle cx="6" cy="18" r="2"/><circle cx="18" cy="18" r="2"/>' },
    { k:'mermas', n:'Mermas', u:BASE+'mermas.html', p:'equipo', i:'<path d="M4 8h3l2-3h6l2 3h3v11H4z"/><circle cx="12" cy="13" r="3.5"/>' },
    { k:'equipo', n:'Equipo', u:'https://diazjavierme-art.github.io/buscaflor-rrhh/', p:'equipo', i:'<circle cx="12" cy="13" r="8"/><path d="M12 9v4l3 2"/><path d="M9 2h6"/>' },
    { k:'stock', n:'Stock', u:BASE+'index.html', p:'pedidos', i:'<path d="M21 8l-9-5-9 5 9 5 9-5z"/><path d="M3 8v8l9 5 9-5V8"/><path d="M12 13v8"/>' }
  ];

  // Ir a otra aplicación: dentro de app.html cambia de pestaña; suelta, abre la página
  window.bfIr = function(k){
    if (!suelta && k !== 'stock') { window.parent.postMessage({ bf:'ir', tab:k }, location.origin); return; }
    location.href = APPS.filter(function(a){ return a.k === k; })[0].u;
  };

  var css = document.createElement('style');
  css.textContent =
    'html.bf-barra{--bf-alto:calc(46px + env(safe-area-inset-top,0px))}' +
    '#bfApps{position:fixed;z-index:35;background:#fff;display:flex;box-sizing:border-box;font-family:"General Sans",system-ui,sans-serif}' +
    '#bfApps a{display:flex;align-items:center;justify-content:center;color:#5B6675;text-decoration:none;font-weight:500;border-radius:10px;-webkit-tap-highlight-color:transparent}' +
    '#bfApps a:hover{color:#16202B;background:#EEF2F7} #bfApps a:focus-visible{outline:2px solid #2F62B8;outline-offset:-2px}' +
    '#bfApps a[aria-current]{background:#36547F;color:#fff}' +
    '#bfApps svg{width:22px;height:22px;stroke:currentColor;fill:none;stroke-width:2;stroke-linecap:round;stroke-linejoin:round}' +
    '@media screen and (max-width:899.98px){' +
      '#bfApps{top:0;left:0;right:0;height:var(--bf-alto);padding:calc(1px + env(safe-area-inset-top,0px)) 4px 1px;gap:2px;border-bottom:1px solid #DDE2E9}' +
      '#bfApps a{flex:1 1 auto;min-width:0;height:44px;padding:0 4px;font-size:13px;white-space:nowrap} #bfApps svg{display:none}' +
      '#bfApps a.solo{flex:none;padding:0 12px;font-size:14px} #bfApps a.solo svg{display:block;width:18px;height:18px;margin-right:4px}' +
      'html.bf-barra{padding-top:var(--bf-alto)} html.bf-barra body{min-height:calc(100vh - var(--bf-alto))}' +
      'html.bf-barra body header{top:var(--bf-alto)}' +
      'html.bf-pedidos body header#cab{padding-top:10px} html.bf-pedidos .dia-cab{top:calc(63px + var(--bf-alto))}' +
      'html.bf-reparto body header{padding-top:12px} html.bf-mermas body header{padding-top:14px}' +
      'html.bf-equipo.bf-barra main{height:calc(100vh - 52px - var(--bf-alto))}' +
    '}' +
    '@media screen and (min-width:900px){' +
      '#bfApps{top:0;bottom:0;left:0;width:92px;flex-direction:column;gap:6px;padding:14px 8px;overflow-y:auto;border-right:1px solid #DDE2E9}' +
      '#bfApps a{flex:none;flex-direction:column;gap:3px;padding:10px 2px;font-size:12px;text-align:center}' +
      'html.bf-barra{padding-left:92px} html.bf-barra .bnav{left:92px}' +
    '}' +
    '@media print{#bfApps{display:none}}';
  document.head.appendChild(css);

  function enlace(txt, url, icono, clase){
    var a = document.createElement('a'); a.href = url; if (clase) a.className = clase;
    a.innerHTML = '<svg viewBox="0 0 24 24" aria-hidden="true">' + icono + '</svg><span></span>'; a.lastChild.textContent = txt; return a;
  }
  var ATRAS = '<path d="M15 6l-6 6 6 6"/>';
  function pintar(p){
    var antes = document.getElementById('bfApps'); if (antes) antes.remove();
    var nav = document.createElement('nav'); nav.id = 'bfApps'; nav.setAttribute('aria-label', 'Aplicaciones de Buscaflor');
    if (!suelta) { if (yo === 'stock') nav.appendChild(enlace('Volver a Pedidos', BASE+'pedidos.html', ATRAS, 'solo')); }
    else if (!p) { if (yo === 'stock' || yo === 'equipo') nav.appendChild(enlace('Volver a Buscaflor', BASE+'app.html', ATRAS, 'solo')); }   // aún no se sabe quién es: app.html decide
    // Repartidor con Reparto instalada como app: se queda como está (salir de ahí abriría el navegador)
    else if (p.javier || yo !== 'reparto' || !instalada()) {
      var ver = APPS.filter(function(a){ return a.k === yo || p.javier || p[a.p] === true; });
      if (ver.length > 1) ver.forEach(function(a){ var e = enlace(a.n, a.u, a.i); if (a.k === yo) e.setAttribute('aria-current', 'page'); nav.appendChild(e); });
    }
    var hay = nav.childNodes.length > 0;
    document.documentElement.classList.toggle('bf-barra', hay); document.documentElement.classList.toggle('bf-' + yo, hay);
    if (hay) document.body.insertBefore(nav, document.body.firstChild);
  }
  function instalada(){ return (window.matchMedia && matchMedia('(display-mode: standalone)').matches) || navigator.standalone === true; }
  function guardados(){ try { return JSON.parse(localStorage.getItem('bf_permisos') || 'null'); } catch(e){ return null; } }
  pintar(guardados());
  // Al entrar, acceso.js dice qué puede ver la cuenta
  var avisar = window.bfAvisarMarco;
  if (avisar) window.bfAvisarMarco = function(p){ avisar(p); pintar(p); };
  window.addEventListener('storage', function(e){ if (e.key === 'bf_permisos') pintar(guardados()); });
})();
