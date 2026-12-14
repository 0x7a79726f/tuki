// Progress is diagnostic only; keep stdout available for existing report consumers.
export function progress(label, total, stream = process.stderr) {
    let completed = 0;
    let last = 0;
    let printed = false;
    const tty = Boolean(stream.isTTY);
    const width = 24;

    function render(force = false) {
        const now = Date.now();
        if (!force && completed !== total && now - last < (tty ? 100 : 15000)) {
            if (tty || completed % 100 !== 0) return;
        }
        if (tty) {
            const filled = total ? Math.floor((completed / total) * width) : width;
            stream.write(
                '\r\x1b[2K' +
                    label +
                    ' [' +
                    '='.repeat(filled) +
                    ' '.repeat(width - filled) +
                    '] ' +
                    completed +
                    '/' +
                    total,
            );
        } else {
            stream.write(label + ': ' + completed + '/' + total + '\n');
        }
        last = now;
        printed = true;
    }

    render(true);
    return {
        advance() {
            completed++;
            render();
        },
        message(message) {
            if (tty && printed) stream.write('\r\x1b[2K');
            stream.write(message + '\n');
            if (tty) render(true);
        },
        finish() {
            if (tty || completed !== total || !printed) render(true);
            if (tty) stream.write('\n');
        },
    };
}
