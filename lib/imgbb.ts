export interface ImgBBUploadResult {
  url: string;
  displayUrl: string;
  deleteUrl?: string;
}

export async function uploadBase64ToImgBB(
  base64OrDataUrl: string,
  apiKey: string,
  name?: string
): Promise<ImgBBUploadResult | null> {
  const cleanKey = apiKey.trim();
  if (!cleanKey) return null;

  const base64 = base64OrDataUrl
    .trim()
    .replace(/^data:[^;]+;base64,/i, '')
    .replace(/\s+/g, '');
  if (!base64) return null;

  const params = new URLSearchParams();
  params.set('image', base64);
  if (name) {
    const safeName = name.replace(/\.[^.]+$/, '').replace(/[^a-zA-Z0-9_-]/g, '-').slice(0, 64);
    if (safeName) params.set('name', safeName);
  }

  try {
    const res = await fetch(`https://api.imgbb.com/1/upload?key=${encodeURIComponent(cleanKey)}`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/x-www-form-urlencoded',
      },
      body: params.toString(),
      signal: AbortSignal.timeout(10_000),
    });

    if (!res.ok) {
      return null;
    }

    const json = await res.json();
    if (!json?.success || !json?.data) {
      return null;
    }

    const url: string | undefined = json.data.url || json.data.display_url || json.data.image?.url;
    const displayUrl: string | undefined = json.data.display_url || url;
    if (!url || !displayUrl) {
      return null;
    }

    return {
      url,
      displayUrl,
      deleteUrl: json.data.delete_url,
    };
  } catch {
    return null;
  }
}
