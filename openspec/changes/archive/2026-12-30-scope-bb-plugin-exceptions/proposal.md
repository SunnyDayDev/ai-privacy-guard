## Why

A third-party plugin can start a thread with a temporary message containing a
generated identifier. BB can reject that message before the plugin can remove
it from the queue. The caller may hide the reason and the conversation may
contain no event to review. A user cannot fix the plugin or use a composer
override on its behalf.

Existing ignore patterns see the Finding's value. They cannot distinguish
the same value in a plugin startup message and a human request.

## What Changes

- Explain rejected plugin submissions independently of the caller's UI.
- Let a user opt into one narrowly defined message format for a specific
  project and plugin on their BB server. No plugin IDs ship with Guard.
- Match the text on each side of the Finding with separate regular
  expressions. Allow alternative presets and regexes for its value.
- Require complete inspection and verify the source, message structure,
  detector provenance and exact identifier range before granting an exception.
- Preserve all other dispatch policies, audit decisions and CLI defaults.

## Impact

This change affects BB dispatch, attributed request audit and an opt-in CLI
response for that adapter. It requires no changes to third-party plugins.
No existing settings migrate automatically.

Out of scope are plugin-wide trust, regexes that redefine Finding ranges, automatic
learning from rejected inputs, editing the outgoing message, replaying
requests, inspecting attachments and intercepting a plugin's own network
traffic outside BB dispatch.
