// The Run buttons beside commands: a click types the command in the page's
// terminal (the lessons' console blocks, the home page's commands to try).
import { h, icon } from './dom.js';
import { runButtonState } from './shell-text.js';

/**
 * Run buttons for one terminal panel; create them after it, so that it
 * hears of a program's start and end first. typing: options for the
 * panel's typeCommand.
 */
export function createRunButtons(vmCtrl, shell, typing) {
  const buttons = [];
  // A foreground program such as vi would take the click's keystrokes as input.
  const render = () => {
    const { disabled, title } = runButtonState({ vmStatus: vmCtrl.state().status, ...shell.foreground() });
    for (const button of buttons) {
      button.disabled = disabled;
      button.title = title;
    }
  };
  const unsubscribers = [vmCtrl.subscribe(render),
    ...['foreground', 'shellExit', 'rebooted'].map((event) => vmCtrl.on(event, render))];
  return {
    /** A button that runs cmd; before the shell runs, the panel queues the command. */
    button(cmd) {
      const button = h('button', {
        type: 'button',
        class: 'console-run',
        'aria-label': `Run in the terminal: ${cmd}`,
        // The second click of a double click is not for a second run.
        onclick: (event) => { if (event.detail < 2) shell.typeCommand(cmd, typing); },
      }, icon('play'), 'Run');
      buttons.push(button);
      render();
      return button;
    },
    dispose() {
      for (const off of unsubscribers) off();
    },
  };
}
