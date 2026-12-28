# Security

## Report a problem

Please don't open a public issue. Use "Report a vulnerability" in this
repository's Security tab if it is there, or write to security@example.com with
`[security]` in the subject. Say what an attacker could do and how to reproduce
it, and take keys out of anything you send.

Problems in llm-exe itself go to the same address. Its own
[security policy](https://github.com/llm-exe/llm-exe/security/policy) says what
to expect after that.

## The gate runs other people's code

`npm run gate -- 1062` downloads that pull request, builds it and runs it on your
machine. The [README](README.md#check-a-build-of-llm-exe) says what the sandbox
blocks. A sandbox lowers the risk and doesn't remove it. On macOS, code inside it
can still read files outside your home folder and the environment of your other
programs. It has no network to send them over, but they could end up in the
gate's report on your machine. Read the diff of a pull request from someone you
don't know before you run the gate on it, or run it on a machine that holds
nothing private.

The desk itself never runs code from a pull request.

## What the desk does with untrusted text

Titles, descriptions, diffs and model replies are written by strangers or shaped
by them. The desk gives them to the model as evidence, removes control characters
before printing, and puts them on the page as plain text. The model's tools can
only read the queue, so an instruction hidden in a pull request can mislead an
answer or a risk score, but it can't change anything on GitHub. Check a review
yourself before you merge on it.

The web page answers only on your own machine and refuses requests from other
sites.

## Keys

Keys come from your environment or from `DESK_KEY_COMMAND`. The desk doesn't
print them or save them. A key in an error message, a saved session or a fixture
is a security problem, so please report it.
