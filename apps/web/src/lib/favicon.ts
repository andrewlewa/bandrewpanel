const DEFAULT_FAVICON = '/favicon.svg';

/** Use the uploaded branding logo as the browser favicon. */
export function applyBrandingFavicon(logoUrl: string | null | undefined): void {
  let link = document.querySelector<HTMLLinkElement>("link[rel~='icon']");
  if (!link) {
    link = document.createElement('link');
    link.rel = 'icon';
    document.head.appendChild(link);
  }
  if (logoUrl) {
    link.href = logoUrl;
    link.removeAttribute('type');
  } else {
    link.href = DEFAULT_FAVICON;
    link.type = 'image/svg+xml';
  }
}
