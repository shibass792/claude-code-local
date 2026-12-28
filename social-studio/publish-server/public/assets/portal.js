'use strict';

const DOWNLOADS = [
  { href: '/downloads/START-SERVER.cmd', title: 'START-SERVER.cmd', desc: 'הפעלת שרת + פורטל HTML' },
  { href: '/downloads/START-SERVER.ps1', title: 'START-SERVER.ps1', desc: 'אותו דבר ב-PowerShell' },
  { href: '/downloads/START-DESKTOP.cmd', title: 'START-DESKTOP.cmd', desc: 'פאנל Electron לאישור' },
  { href: '/downloads/START-DESKTOP.ps1', title: 'START-DESKTOP.ps1', desc: 'פאנל ב-PowerShell' },
  { href: '/downloads/OPEN-PORTAL.cmd', title: 'OPEN-PORTAL.cmd', desc: 'פתיחת הפורטל בדפדפן' },
  { href: '/downloads/OPEN-PORTAL.ps1', title: 'OPEN-PORTAL.ps1', desc: 'פתיחת פורטל ב-PowerShell' },
  { href: '/downloads/SYNC-DRIVE.cmd', title: 'SYNC-DRIVE.cmd', desc: 'סנכרון SQL ל-Google Drive' },
  { href: '/downloads/SYNC-DRIVE.ps1', title: 'SYNC-DRIVE.ps1', desc: 'סנכרון Drive ב-PowerShell' },
  { href: '/downloads/INIT-LOCAL-SQL.cmd', title: 'INIT-LOCAL-SQL.cmd', desc: 'יצירת SQLite מקומי' },
  { href: '/downloads/INIT-LOCAL-SQL.ps1', title: 'INIT-LOCAL-SQL.ps1', desc: 'SQL מקומי ב-PowerShell' },
  { href: '/downloads/ShiBass-Social-Studio.cmd', title: 'ShiBass-Social-Studio.cmd', desc: 'לאנצ׳ר משורש launchers' },
];

function renderDownloads() {
  const el = document.getElementById('downloads');
  if (!el) return;
  el.innerHTML = DOWNLOADS.map(
    (d) => `<a class="dl" href="${d.href}" download>
      <strong dir="ltr">${d.title}</strong>
      <span>${d.desc}</span>
    </a>`
  ).join('');
}

async function loadHealth() {
  const line = document.getElementById('health-line');
  try {
    const res = await fetch('/v1/health');
    const data = await res.json();
    if (line) {
      line.textContent = data.ok
        ? `שרת פעיל · dryRun=${data.dryRun !== false} · אישור רק בפאנל · SQL מקומי`
        : 'שרת הגיב עם שגיאה';
    }
  } catch {
    if (line) line.textContent = 'לא מצליח לקרוא /v1/health — ודא שהשרת רץ';
  }
}

renderDownloads();
void loadHealth();
