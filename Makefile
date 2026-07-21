.PHONY: build clean install install-recovery uninstall verify

build:
	python3 scripts/build.py

clean:
	rm -rf dist

install:
	./install.sh

install-recovery:
	./install.sh --recovery

uninstall:
	./uninstall.sh

verify:
	./scripts/verify.sh
