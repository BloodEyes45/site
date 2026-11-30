import { escapeHtml } from './utils.js';

const RELEASE_KEY = 'sema-release-seen';

export const RELEASE = {
  id: '1.8.0',
  title: 'Sema 1.8',
  subtitle: 'Kış geldi; akvaryum canlandı, kendi programın da yanında.',
  items: [
    {
      title: 'Kış görünümü',
      text: 'Uygulama soğuk mavi-gri bir kış paletine geçti. Kenarlarda karlı çamlar, arka planda yavaş yağan kar ve ayaz var; açık/koyu düğmesi kışın içinde de çalışmaya devam ediyor.',
      icon: '❄',
    },
    {
      title: 'Benim ders programım',
      text: 'Dersler ekranının üstündeki “Sema / Benim” geçişiyle kendi programına bakabilir, ders ekleyip düzenleyebilirsin. İki programın hatırlatıcıları ayrı ayrı açılıp kapanıyor.',
      icon: '⇄',
    },
    {
      title: 'Akvaryumda zemin canlıları',
      text: 'Kaplumbağa, yengeç, salyangoz ve deniz yıldızı artık kumda yaşıyor. Balıklar da yüzdükleri yöne bakıyor; tanka dokununca su halkaları oluşuyor.',
      icon: '🐢',
    },
    {
      title: 'Daha akıcı geçişler',
      text: 'Sekmeler yönlü kaymayla açılıyor, kartlar sırayla beliriyor, alt çubuk ve düğmeler dokunuşa küçük tepkiler veriyor.',
      icon: '✦',
    },
    {
      title: 'Bildirimle daha çok etkileşim',
      text: 'Bugün ekranında yaklaşan dersin canlı geri sayımı var. Hatırlatıcılar ekranında cihaz sağlığı, yaklaşan bildirimler ve dokununca ilgili dersi vurgulama eklendi.',
      icon: '🔔',
    },
    {
      title: 'Uygulama içi hızlı menü',
      text: 'Alt çubuğa veya üst başlığa basılı tutunca Bugün, Dersler, Yeni not ve Benim programım kısayolları açılıyor. iPhone ana ekranı manifest kısayollarını göstermediği için bu menü uygulamanın içinde.',
      icon: '⌘',
    },
  ],
};

export function releasePending() {
  try {
    return localStorage.getItem(RELEASE_KEY) !== RELEASE.id;
  } catch {
    return true;
  }
}

export function markReleaseSeen() {
  try {
    localStorage.setItem(RELEASE_KEY, RELEASE.id);
  } catch {
    // Depolama kapalıysa bir sonraki açılışta tekrar denenir.
  }
}

export function releaseSheetContent() {
  return `
    <div class="release">
      <h2 class="release__title">${escapeHtml(RELEASE.title)}</h2>
      <p class="release__sub">${escapeHtml(RELEASE.subtitle)}</p>
      <ul class="release__list">
        ${RELEASE.items
          .map(
            (item) => `
              <li class="release__item">
                <span class="release__icon" aria-hidden="true">${item.icon}</span>
                <div>
                  <strong>${escapeHtml(item.title)}</strong>
                  <p>${escapeHtml(item.text)}</p>
                </div>
              </li>`,
          )
          .join('')}
      </ul>
      <button class="primary release__cta" data-sheet-close>Başlayalım</button>
      <p class="release__once">Bu ekran yalnızca bir kez gösterilir.</p>
    </div>`;
}

export function openReleaseSheet(openSheet) {
  const sheet = openSheet?.({
    title: 'Neler yeni',
    kind: 'release',
    content: releaseSheetContent(),
    onClose: () => markReleaseSeen(),
  });
  // Okuyup okumadığından bağımsız olarak bir daha gösterilmesin.
  markReleaseSeen();
  return sheet;
}
