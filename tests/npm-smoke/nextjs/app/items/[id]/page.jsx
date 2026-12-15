import { recordRuntime } from '../../../runtime';

export function generateStaticParams() {
    return [{ id: 'one' }, { id: 'two' }];
}

export const dynamicParams = false;

export default async function Item({ params }) {
    const { id } = await params;
    recordRuntime(`item:${id}`);

    return <p id="item">item {id}</p>;
}
