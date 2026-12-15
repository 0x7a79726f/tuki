import { recordRuntime } from '../../runtime';
import message from './message.txt';

export default function StaticPage() {
    recordRuntime('static');

    return (
        <>
            <p id="static">static page rendered at build time</p>
            <p id="message">{message}</p>
        </>
    );
}
