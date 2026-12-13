"""Generate the official manifest using cached, verified libraries without pip or network."""

from pathlib import Path
import sys


def main():
    source = Path(sys.argv[1]).resolve()
    sys.path.insert(0, sys.argv[3])
    sys.path.insert(0, str(source / "tools"))
    import localpaths  # noqa: E402,F401
    from manifest.update import create_parser, run

    arguments = create_parser().parse_args([
        "--no-download", "--no-parallel", "--tests-root", str(source), "--path", sys.argv[2],
    ])
    run(**vars(arguments))


if __name__ == "__main__":
    main()
