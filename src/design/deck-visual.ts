/** Offscreen rendering of the Windows toolbar. Never launches the host or binds ports. */
import { mkdtempSync, writeFileSync, readFileSync, mkdirSync } from 'node:fs';
import { resolve, join } from 'node:path';
import { runSync } from '../core/run-command.js';
import { references } from './visual-reference.js';

mkdirSync('.runtime/gv-visual', { recursive: true });
const dir = mkdtempSync(resolve('.runtime/gv-visual/deck-'));
const sdk = process.env.DOTNET_ROOT ? join(process.env.DOTNET_ROOT, 'dotnet.exe') : 'dotnet';
const source = resolve('apps/gv-deck/source/personal/desktop/GVDeck.csproj');
writeFileSync(
  join(dir, 'Snapshot.csproj'),
  `<Project Sdk="Microsoft.NET.Sdk">
<PropertyGroup><TargetFramework>net10.0-windows</TargetFramework><UseWindowsForms>true</UseWindowsForms><OutputType>Exe</OutputType></PropertyGroup>
<ItemGroup><ProjectReference Include="${source.replaceAll('&', '&amp;')}"/></ItemGroup>
</Project>`,
);
writeFileSync(
  join(dir, 'Program.cs'),
  `using System;
using System.Drawing;
using System.Windows.Forms;
using System.Reflection;
static class Snapshot {
 [STAThread] static void Main(){
  var type=Assembly.Load("GVDeck").GetType("Desktop",true);
  const BindingFlags scope=BindingFlags.NonPublic|BindingFlags.Static;
  foreach(var mode in new[]{"light","dark"}){
   type.GetField("light",scope).SetValue(null,mode=="light");
   using var canvas=new Bitmap(480,48);
   using var graphics=Graphics.FromImage(canvas);
   for(int index=0;index<3;index++){
    using var button=(Button)type.GetMethod("ActionButton",scope).Invoke(null,new object[]{index==0?"Vincular teléfono":"Conectar USB",index==0});
    button.AutoSize=false;
    button.Bounds=new Rectangle(-2000,-2000,160,48);
    button.Enabled=index!=2;
    using var image=new Bitmap(160,48);
    button.DrawToBitmap(image,new Rectangle(0,0,160,48));
    graphics.DrawImageUnscaled(image,index*160,0);
   }
   canvas.Save(mode+".png",System.Drawing.Imaging.ImageFormat.Png);
  }
 }
}`,
);
const result = runSync(sdk, ['run', '--project', 'Snapshot.csproj', '-c', 'Release'], {
  cwd: dir,
  timeout: 120000,
});
if (result.status !== 0) throw Error(result.stdout + ' ' + result.stderr);
const suite = references(
  process.argv.find((x) => x.startsWith('--name='))?.slice(7) ?? 'deck',
  process.argv.includes('--record'),
);
for (const mode of ['dark', 'light'])
  await suite.check('deck-' + mode, readFileSync(join(dir, mode + '.png')));
suite.finish();
