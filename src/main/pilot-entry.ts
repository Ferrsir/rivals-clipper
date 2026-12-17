import {app, dialog} from 'electron';
import {PILOT_NAME, pilotParent, preparePilot} from './private-pilot';
// Configure the profile before loading main or creating a session, window, library or credential vault.
try {
  app.setName(PILOT_NAME);
  const p=preparePilot(pilotParent(process.env));
  app.setPath('userData',p.profile);
  app.setPath('sessionData',p.session);
  app.setAppLogsPath(p.logs);
  app.setPath('crashDumps',p.crash);
  app.setAppUserModelId('com.ferris.sixstack.privatepilot');
  if (app.requestSingleInstanceLock()) require('./main');
  else app.exit(0);
} catch(e) {
  dialog.showErrorBox('SixStack Pilot could not start', 'The private profile could not be opened. Your usual install was not used.\n'+(e instanceof Error?e.message:String(e)));
  app.exit(1);
}
