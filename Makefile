.PHONY: test format

test:
	bash scripts/test.sh

format:
	terraform fmt -check -recursive infra
