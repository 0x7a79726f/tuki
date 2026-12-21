import sharp from 'sharp';
import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { ImageResponse } from 'next/og';
import { appName } from './shared';

const icon = readFile(path.join(process.cwd(), 'public/icon.png'), 'base64');
const fontDirectory = path.join(process.cwd(), 'node_modules/geist/dist/fonts/geist-sans');
const regularFont = readFile(path.join(fontDirectory, 'Geist-Regular.ttf'));
const semiboldFont = readFile(path.join(fontDirectory, 'Geist-SemiBold.ttf'));

interface OgImage {
    title: string;
    description?: string;
    section: string;
    home?: boolean;
}

// The SVG rasterizer used by ImageResponse drops WebP backgrounds.
const artwork = sharp(path.join(process.cwd(), 'src/lib/social.webp'))
    .jpeg({ quality: 92 })
    .toBuffer();

export async function createOgImage({ title, description, section, home = false }: OgImage) {
    const iconUrl = `data:image/png;base64,${await icon}`;

    return new ImageResponse(
        <div
            style={{
                width: '100%',
                height: '100%',
                display: 'flex',
                flexDirection: 'column',
                padding: '56px 62px',
                fontFamily: 'Geist',
                color: '#fff9ee',
                background: '#0d111c',
            }}
        >
            {/* oxlint-disable-next-line next/no-img-element */}
            <img
                src={`data:image/jpeg;base64,${(await artwork).toString('base64')}`}
                width={1200}
                height={630}
                alt=""
                style={{ position: 'absolute', top: 0, left: 0 }}
            />
            <div
                style={{
                    display: 'flex',
                    alignItems: 'center',
                    fontSize: 44,
                    fontWeight: 600,
                    gap: 12,
                }}
            >
                {/* oxlint-disable-next-line next/no-img-element */}
                <img src={iconUrl} width={62} height={62} alt="" />
                {appName}
            </div>
            <div
                style={{
                    display: 'flex',
                    flexDirection: 'column',
                    flex: 1,
                    justifyContent: 'center',
                    width: 660,
                }}
            >
                <div
                    style={{
                        display: 'block',
                        fontSize: home ? 76 : title.length > 36 ? 50 : 64,
                        fontWeight: 600,
                        letterSpacing: '-0.045em',
                        lineHeight: 1.08,
                        lineClamp: 3,
                    }}
                >
                    {title}
                </div>
                {description && (
                    <div
                        style={{
                            display: 'block',
                            color: '#dae4f0',
                            fontSize: 26,
                            lineHeight: 1.4,
                            marginTop: 22,
                            lineClamp: 3,
                            width: 590,
                        }}
                    >
                        {description}
                    </div>
                )}
            </div>
            <div style={{ display: 'flex', color: '#ffbf69', fontSize: 24 }}>
                tuki.js.org · {section}
            </div>
        </div>,
        {
            width: 1200,
            height: 630,
            fonts: [
                { name: 'Geist', data: await regularFont, weight: 400, style: 'normal' },
                { name: 'Geist', data: await semiboldFont, weight: 600, style: 'normal' },
            ],
        },
    );
}
