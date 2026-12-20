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

// Satori accepts JPEG. Keep the larger WebP out of the social image renderer.
const artwork = readFile(path.join(process.cwd(), 'src/lib/tuki-og.jpg'), 'base64');

export async function createOgImage({ title, description, section, home = false }: OgImage) {
    const iconUrl = `data:image/png;base64,${await icon}`;

    return new ImageResponse(
        <div
            style={{
                width: '100%',
                height: '100%',
                display: 'flex',
                flexDirection: 'column',
                justifyContent: 'space-between',
                background: '#000000',
                color: '#ededed',
                fontFamily: 'Geist',
                padding: '42px 60px',
                border: '1px solid #292929',
            }}
        >
            <div
                style={{
                    display: 'flex',
                    alignItems: 'center',
                    justifyContent: 'space-between',
                    borderBottom: '1px solid #343434',
                    paddingBottom: 14,
                    fontSize: 25,
                    color: '#a3a3a3',
                }}
            >
                <div style={{ display: 'flex', alignItems: 'center', color: '#ededed' }}>
                    {/* ImageResponse renders plain elements, not next/image. */}
                    {/* oxlint-disable-next-line next/no-img-element */}
                    <img src={iconUrl} alt="" width={66} height={66} />
                    <span style={{ fontSize: 37, fontWeight: 600, letterSpacing: '-0.04em' }}>
                        {appName}
                    </span>
                </div>
                <span>{section}</span>
            </div>
            <div style={{ display: 'flex', alignItems: 'center', gap: 24 }}>
                <div style={{ display: 'flex', flexDirection: 'column', flex: 1, minWidth: 0 }}>
                    <div
                        style={{
                            display: 'block',
                            wordBreak: 'break-word',
                            fontSize: home ? 68 : title.length > 35 ? 46 : 59,
                            fontWeight: 600,
                            lineHeight: 1.06,
                            letterSpacing: '-0.055em',
                            lineClamp: 3,
                        }}
                    >
                        {title}
                    </div>
                    {description ? (
                        <div
                            style={{
                                display: 'block',
                                color: '#a3a3a3',
                                fontSize: 26,
                                lineHeight: 1.4,
                                marginTop: 24,
                                lineClamp: 3,
                            }}
                        >
                            {description}
                        </div>
                    ) : null}
                </div>
                {/* oxlint-disable-next-line next/no-img-element */}
                <img
                    src={`data:image/jpeg;base64,${await artwork}`}
                    alt=""
                    width={510}
                    height={340}
                />
            </div>
            <div
                style={{
                    display: 'flex',
                    justifyContent: 'space-between',
                    borderTop: '1px solid #343434',
                    paddingTop: 21,
                    color: '#a3a3a3',
                    fontSize: 23,
                }}
            >
                <span>tuki.js.org</span>
                <span>github.com/tukijs/tuki</span>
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
