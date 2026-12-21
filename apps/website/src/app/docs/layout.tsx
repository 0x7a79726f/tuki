import type { Node } from 'fumadocs-core/page-tree';
import {
    type LucideIcon,
    BookOpen,
    Download,
    Rocket,
    Boxes,
    Package,
    Plug,
    Server,
    Cable,
    ArrowDownToLine,
    Network,
    Cpu,
    Workflow,
    Radio,
    File,
    Copy,
    Database,
    KeyRound,
    Binary,
    Link2,
    FolderSearch,
    Braces,
    Puzzle,
    Send,
    Layers,
    CodeXml,
    FileCode,
    Hammer,
    FlaskConical,
    ClipboardCheck,
    ShieldCheck,
    ChartNoAxesCombined,
} from 'lucide-react';
import { source } from '@/lib/source';
import { DocsLayout } from 'fumadocs-ui/layouts/docs';

const topics: Record<string, LucideIcon> = {
    index: BookOpen,
    installation: Download,
    'getting-started': Rocket,
    modules: Boxes,
    'node-compat': Package,
    'native-addons': Plug,
    http: Server,
    websocket: Cable,
    fetch: ArrowDownToLine,
    networking: Network,
    workers: Cpu,
    'async-context': Workflow,
    events: Radio,
    blob: File,
    'structured-clone': Copy,
    storage: Database,
    crypto: KeyRound,
    encoding: Binary,
    url: Link2,
    glob: FolderSearch,
    wasm: Braces,
    extensions: Puzzle,
    'embedded-fetch': Send,
    architecture: Layers,
    libjs: CodeXml,
    webidl: FileCode,
    builds: Hammer,
    'runtime-testing': FlaskConical,
    'compatibility-reporting': ClipboardCheck,
    stabilization: ShieldCheck,
    benchmarks: ChartNoAxesCombined,
    commonjs: Package,
    extension: Puzzle,
    'lazy-loading': Download,
    'libjs-memory': Cpu,
    module: Boxes,
    package: Package,
};

function topicNode(node: Node): Node {
    if (node.type === 'separator') return node;

    if (node.type === 'folder') {
        return {
            ...node,
            icon: <ChartNoAxesCombined aria-hidden="true" />,
            children: node.children.map(topicNode),
        };
    }

    const topic = node.url.replace(/^\/docs\/?/, '').replace(/\/$/, '');
    const slug = topic.replace(/^benchmarks\//, '');
    const Icon = topics[slug || 'index'] ?? FileCode;

    return { ...node, icon: <Icon aria-hidden="true" /> };
}

export default function Layout({ children }: LayoutProps<'/docs'>) {
    const tree = source.getPageTree();

    return (
        <DocsLayout
            tree={{ ...tree, children: tree.children.map(topicNode) }}
            nav={{ title: 'Documentation' }}
            searchToggle={{ enabled: false }}
            themeSwitch={{ enabled: false }}
        >
            {children}
        </DocsLayout>
    );
}
