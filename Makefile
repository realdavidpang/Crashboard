.PHONY: help mac windows linux test

help:
	@printf '%s\n' 'make mac       Build the native macOS app' \
		'make windows   Build the Windows folder (ARCH=x64 or ARCH=arm64)' \
		'make linux     Build the Linux folder (ARCH=x64 or ARCH=arm64)' \
		'make test      Run the desktop and backend tests'

mac:
	./build.sh

windows: node_modules/.package-lock.json
	npm run build:windows -- $(ARCH)

linux: node_modules/.package-lock.json
	npm run build:linux -- $(ARCH)

node_modules/.package-lock.json: package.json package-lock.json
	npm ci

test:
	npm test
	python3 -m unittest discover -s backend -v
