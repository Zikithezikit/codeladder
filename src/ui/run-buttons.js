// The Run buttons beside commands, and the manual pages a lesson names: a
// click types the command in the page's terminal (the lessons' console
// blocks, the home page's commands to try).
import { h, icon } from './dom.js';
import { heldFor, runButtonState, takesKeys } from './shell-text.js';

// A program that ends sooner does not disable the buttons. Linux reports the
// foreground every 500 ms: between two reports, or the one that says it
// ended would come just after this.
const SHORT_MS = 1250;

/**
 * Run buttons for one terminal panel; create them after it, so that it
 * hears of a program's start and end first. typing: options for the
 * panel's typeCommand.
 */
export function createRunButtons(vmCtrl, shell, typing) {
  const buttons = [];
  // A foreground program such as vi would take the click's keystrokes as
  // input. One that ends soon, such as gcc, only makes the click wait for
  // the prompt (createPromptInput), and an open page is closed for it.
  let busy = false;
  const render = () => {
    const { disabled, title } = runButtonState({ vmStatus: vmCtrl.state().status, busy, name: shell.foreground().name });
    for (const button of buttons) {
      button.disabled = disabled;
      button.title = title;
    }
  };
  const running = heldFor(SHORT_MS, (held) => {
    busy = held;
    render();
  });
  const update = () => {
    running(takesKeys(shell.foreground()));
    render();
  };
  const unsubscribers = [vmCtrl.subscribe(update), () => running(false),
    ...['foreground', 'shellExit', 'rebooted'].map((event) => vmCtrl.on(event, update))];
  const create = (cmd, props, options, ...content) => {
    const button = h('button', {
      type: 'button',
      ...props,
      // The second click of a double click is not for a second run, but it
      // took the focus back from the terminal.
      onclick: (event) => {
        if (event.detail < 2) shell.typeCommand(cmd, options);
        else shell.focusAfterClick();
      },
    }, ...content);
    buttons.push(button);
    render();
    return button;
  };
  return {
    /** A button that runs cmd; before the shell runs, the panel queues the command. */
    button: (cmd) => create(cmd, { class: 'console-run', 'aria-label': `Run in the terminal: ${cmd}` }, typing, icon('play'), 'Run'),
    /** A manual page's command (man 2 open) that opens it. Reading leaves nothing worth a "Leave site?". */
    page: (cmd) => create(cmd, { class: 'link-button', 'aria-label': `Open in the terminal: ${cmd}` }, { markUsed: false }, h('code', null, cmd)),
    dispose() {
      for (const off of unsubscribers) off();
    },
  };
}
