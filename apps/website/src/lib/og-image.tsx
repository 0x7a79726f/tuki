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

const nodeStyle = {
    display: 'flex',
    flexDirection: 'column',
    justifyContent: 'center',
    flex: 1,
    padding: '16px 18px',
    background: '#0a0a0a',
    border: '1px solid #454545',
    borderRadius: 6,
    fontSize: 24,
} as const;

function Connector() {
    return (
        <div
            style={{
                display: 'flex',
                height: 32,
                margin: '0 96px',
                borderLeft: '1px solid #777',
                borderRight: '1px solid #777',
            }}
        />
    );
}

function RuntimeDiagram() {
    return (
        <div style={{ display: 'flex', flexDirection: 'column', width: 388 }}>
            <div style={{ display: 'flex', gap: 12 }}>
                <div style={nodeStyle}>CLI</div>
                <div style={nodeStyle}>Rust host</div>
            </div>
            <Connector />
            <div
                style={{
                    display: 'flex',
                    flexDirection: 'column',
                    gap: 14,
                    background: '#ededed',
                    color: '#0a0a0a',
                    padding: '22px 20px',
                    borderRadius: 6,
                }}
            >
                <div style={{ display: 'flex', fontSize: 34, fontWeight: 600 }}>Tuki</div>
                <div
                    style={{
                        display: 'flex',
                        fontSize: 19,
                        borderTop: '1px solid #999',
                        paddingTop: 12,
                    }}
                >
                    Modules · APIs · Event loop
                </div>
            </div>
            <Connector />
            <div style={{ display: 'flex', gap: 12 }}>
                <div style={nodeStyle}>
                    LibJS
                    <span style={{ fontSize: 18, color: '#a3a3a3', marginTop: 6 }}>
                        JS execution
                    </span>
                </div>
                <div style={nodeStyle}>
                    Tokio
                    <span style={{ fontSize: 18, color: '#a3a3a3', marginTop: 6 }}>Async I/O</span>
                </div>
            </div>
        </div>
    );
}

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
            <div style={{ display: 'flex', alignItems: 'center', gap: 46 }}>
                <div style={{ display: 'flex', flexDirection: 'column', flex: 1, minWidth: 0 }}>
                    <div
                        style={{
                            display: 'block',
                            fontSize: home ? 69 : title.length > 50 ? 55 : 76,
                            fontWeight: 600,
                            lineHeight: 1.06,
                            letterSpacing: '-0.055em',
                            lineClamp: home ? 3 : 2,
                        }}
                    >
                        {title}
                    </div>
                    {description ? (
                        <div
                            style={{
                                display: 'block',
                                color: '#a3a3a3',
                                fontSize: home ? 28 : 32,
                                lineHeight: 1.4,
                                marginTop: 24,
                                lineClamp: 3,
                            }}
                        >
                            {description}
                        </div>
                    ) : null}
                </div>
                {home ? <RuntimeDiagram /> : null}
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
