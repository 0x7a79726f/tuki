import Image from 'next/image';

const sizes = {
    bridge: [760, 380],
    river: [760, 428],
    trail: [1440, 480],
    window: [960, 640],
    lost: [900, 506],
};

export function Painting({ name }: { name: keyof typeof sizes }) {
    return (
        <Image
            className={'painting ' + name}
            src={(process.env.NEXT_PUBLIC_BASE_PATH || '') + '/art/' + name + '.webp'}
            width={sizes[name][0]}
            height={sizes[name][1]}
            alt=""
            unoptimized
        />
    );
}
