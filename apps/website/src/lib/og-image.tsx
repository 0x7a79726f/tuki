import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { ImageResponse } from 'next/og';
import { appName } from './shared';

// The avatar is a white candle on black, so it sits on a black card without a visible edge.
const icon = readFile(path.join(process.cwd(), 'public/icon.png'), 'base64');

interface OgImage {
    title: string;
    description?: string;
    section: string;
}

export async function createOgImage({ title, description, section }: OgImage) {
    const iconUrl = `data:image/png;base64,${await icon}`;

    return new ImageResponse(
        <div
            style={{
                width: '100%',
                height: '100%',
                display: 'flex',
                position: 'relative',
                background: '#000000',
                color: '#ffffff',
            }}
        >
            {/* ImageResponse renders plain elements, not next/image. */}
            {/* oxlint-disable-next-line next/no-img-element */}
            <img
                src={iconUrl}
                alt=""
                width={600}
                height={600}
                style={{ position: 'absolute', top: 15, right: -90 }}
            />
            <div
                style={{
                    position: 'absolute',
                    top: -90,
                    right: -40,
                    width: 500,
                    height: 500,
                    display: 'flex',
                    background:
                        'radial-gradient(circle, rgba(255, 190, 110, 0.22), transparent 65%)',
                }}
            />
            <div
                style={{
                    width: 830,
                    height: '100%',
                    display: 'flex',
                    flexDirection: 'column',
                    justifyContent: 'space-between',
                    padding: '64px 0 64px 72px',
                }}
            >
                <div style={{ display: 'flex', fontSize: 28, color: '#a3a3a3' }}>{section}</div>
                <div style={{ display: 'flex', flexDirection: 'column' }}>
                    <div
                        style={{
                            display: 'block',
                            fontSize: title.length > 28 ? 60 : 76,
                            lineHeight: 1.1,
                            letterSpacing: '-0.03em',
                            lineClamp: 3,
                        }}
                    >
                        {title}
                    </div>
                    {description ? (
                        <div
                            style={{
                                display: 'block',
                                marginTop: 28,
                                fontSize: 30,
                                lineHeight: 1.45,
                                color: '#b5b5b5',
                                lineClamp: 3,
                            }}
                        >
                            {description}
                        </div>
                    ) : null}
                </div>
                <div style={{ display: 'flex', alignItems: 'center', fontSize: 34 }}>
                    <div
                        style={{
                            width: 40,
                            height: 4,
                            marginRight: 18,
                            background: '#ffffff',
                        }}
                    />
                    {appName}
                </div>
            </div>
        </div>,
        { width: 1200, height: 630 },
    );
}
