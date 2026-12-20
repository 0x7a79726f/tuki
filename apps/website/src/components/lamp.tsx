import Image from 'next/image';

export function Lamp() {
    return (
        <Image
            className="tuki-lamp"
            src={(process.env.NEXT_PUBLIC_BASE_PATH || '') + '/tuki.webp'}
            width={1350}
            height={900}
            alt=""
            unoptimized
            loading="eager"
        />
    );
}
