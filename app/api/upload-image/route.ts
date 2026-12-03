import { NextRequest, NextResponse } from 'next/server';
import { uploadBase64ToImgBB } from '@/lib/imgbb';

interface UploadImageBody {
  image?: string;
  name?: string;
  imgbbApiKey?: string;
}

export async function POST(req: NextRequest) {
  try {
    const body = (await req.json()) as UploadImageBody;
    const image = body.image?.trim();
    if (!image) {
      return NextResponse.json({ error: 'Image payload is required.' }, { status: 400 });
    }

    const apiKey = process.env.IMGBB_API_KEY?.trim() || body.imgbbApiKey?.trim() || '';
    if (!apiKey) {
      return NextResponse.json(
        { error: 'No ImgBB API key configured. Set IMGBB_API_KEY in .env or AI settings.' },
        { status: 400 }
      );
    }

    const result = await uploadBase64ToImgBB(image, apiKey, body.name);
    if (!result) {
      return NextResponse.json({ error: 'ImgBB upload failed.' }, { status: 502 });
    }

    return NextResponse.json(result);
  } catch (err: unknown) {
    const message = err instanceof Error ? err.message : 'Failed to upload image.';
    return NextResponse.json({ error: message }, { status: 500 });
  }
}
