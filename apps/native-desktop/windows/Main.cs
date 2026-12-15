using System;
using System.IO;
using System.Net;
using System.Net.Http;
using System.Threading.Tasks;
using System.Windows;
using System.Windows.Controls;
using System.Windows.Media;
using System.Windows.Threading;

sealed class MainWindow : Window
{
    readonly Reader client = new(Path.Combine(Environment.GetFolderPath(
        Environment.SpecialFolder.LocalApplicationData), "FoloFreeQA", "session.bin"), new HttpClientHandler());
    readonly TextBox address = new();
    readonly PasswordBox password = new();
    readonly StackPanel login = new() { Width = 350, VerticalAlignment = VerticalAlignment.Center };
    readonly DockPanel library = new() { Visibility = Visibility.Collapsed };
    readonly ListBox list = new() { Width = 340, BorderThickness = new Thickness(0) };
    readonly TextBox article = new() { IsReadOnly = true, TextWrapping = TextWrapping.Wrap,
        Padding = new Thickness(32), BorderThickness = new Thickness(0), FontSize = 18,
        VerticalScrollBarVisibility = ScrollBarVisibility.Auto };
    readonly TextBlock status = new() { Foreground = Brushes.OrangeRed };
    readonly DesktopUpdates updates = new();
    readonly TextBlock updateStatus = new() { VerticalAlignment = VerticalAlignment.Center };
    readonly DispatcherTimer timer = new() { Interval = TimeSpan.FromMinutes(15) };

    [STAThread]
    static void Main()
    {
        if (Environment.GetCommandLineArgs() is [_, "--finish-update", var pid])
        {
            Environment.ExitCode = DesktopUpdates.Finish(pid);
            return;
        }
#if UPDATE_FIXTURE
        if (Environment.GetCommandLineArgs() is [_, "--exercise-update", var root])
        {
            try { UpdateFixture.Run(root).GetAwaiter().GetResult(); }
            catch { Environment.ExitCode = 1; }
            return;
        }
#endif
#if DEBUG
        if (Environment.GetCommandLineArgs().Length == 2 && Environment.GetCommandLineArgs()[1] == "--fixture")
        {
            try { Fixture.Run().GetAwaiter().GetResult(); }
            catch { Environment.ExitCode = 1; }
            return;
        }
#endif
        new Application().Run(new MainWindow());
    }

    async Task Run(Func<Task> work)
    {
        if (!IsEnabled) return;
        IsEnabled = false;
        status.Text = "正在连接…";
        try { await work(); status.Text = ""; }
        catch (UriFormatException) { status.Text = "请输入 HTTPS 服务根地址"; }
        catch (HttpRequestException ex) when (ex.StatusCode == HttpStatusCode.Unauthorized)
        {
            Reset();
            status.Text = "密码错误或会话已过期";
        }
        catch { status.Text = "请求失败，请检查服务地址、网络和本地存储后重试"; }
        finally { IsEnabled = true; }
    }

    void Reset()
    {
        updates.Cancel();
        updateStatus.Text = "";
        list.Items.Clear();
        article.Clear();
        library.Visibility = Visibility.Collapsed;
        login.Visibility = Visibility.Visible;
    }

    async Task Refresh()
    {
        library.Visibility = Visibility.Visible;
        login.Visibility = Visibility.Collapsed;
        var rows = await client.List();
        _ = CheckUpdate(false);
        list.Items.Clear();
        foreach (var row in rows) list.Items.Add(row);
        if (rows.Length == 0) article.Text = "暂无文章";
    }

    async Task CheckUpdate(bool manual)
    {
        if (!updates.Available || library.Visibility != Visibility.Visible) return;
        if (manual) updateStatus.Text = "正在检查更新…";
        var message = await updates.Check(() => client.UpdateSession, manual);
        if (message != null && library.Visibility == Visibility.Visible) updateStatus.Text = message;
        if (manual && !updates.Enabled && updates.HasUpdate)
        {
            if (MessageBox.Show(this, "更新包已验证，现在退出并更新吗？", "Folo Free",
                MessageBoxButton.YesNo, MessageBoxImage.Question) == MessageBoxResult.Yes) Close();
            else { updates.Cancel(); updateStatus.Text = ""; }
        }
    }

    void AddUpdates(Panel bar)
    {
        if (!updates.Available) return;
        var enabled = new CheckBox { Content = "自动更新", IsChecked = updates.Enabled,
            VerticalAlignment = VerticalAlignment.Center, Margin = new Thickness(8,0,12,0) };
        var check = new Button { Content = "检查更新", Padding = new Thickness(12,6,12,6),
            Margin = new Thickness(0,8,12,8) };
        check.Click += async (_, _) => {
            check.IsEnabled = false;
            try { await CheckUpdate(true); }
            finally { check.IsEnabled = true; }
        };
        enabled.Click += async (_, _) => {
            try
            {
                updates.Enable(enabled.IsChecked == true);
                updateStatus.Text = "";
                if (updates.Enabled) await CheckUpdate(false);
            }
            catch
            {
                enabled.IsChecked = updates.Enabled;
                updateStatus.Text = "无法保存更新设置";
            }
        };
        bar.Children.Add(enabled);
        bar.Children.Add(check);
        bar.Children.Add(updateStatus);
        updateStatus.Text = updates.PreviousResult() ?? "";
        timer.Tick += async (_, _) => await CheckUpdate(false);
        timer.Start();
        Activated += async (_, _) => await CheckUpdate(false);
        Closed += (_, _) => { timer.Stop(); updates.OnExit(); };
    }

    Button ActionButton(string label, Func<Task> action)
    {
        var button = new Button { Content = label, Padding = new Thickness(16,6,16,6),
            Margin = new Thickness(0,8,8,8) };
        button.Click += async (_, _) => await Run(action);
        return button;
    }

    MainWindow()
    {
        Title = "Folo Free QA";
        Width = 1100; Height = 740; MinWidth = 760; MinHeight = 480;
        FontSize = 15;
        var root = new DockPanel { Margin = new Thickness(20) };
        Content = root;
        DockPanel.SetDock(status, Dock.Top);
        root.Children.Add(status);
        var pages = new Grid();
        root.Children.Add(pages);
        pages.Children.Add(login);
        pages.Children.Add(library);
        login.Children.Add(new TextBlock { Text = "Folo Free", FontSize = 32, FontWeight = FontWeights.Bold });
        if (updates.Site is string site) address.Text = site;
        else
        {
            login.Children.Add(new Label { Content = "HTTPS 服务地址" });
            login.Children.Add(address);
        }
        login.Children.Add(new Label { Content = "阅读密码" });
        login.Children.Add(password);
        var submit = ActionButton("登录", async () => {
            var secret = password.Password;
            password.Clear();
            await client.Login(address.Text.Trim(), secret);
            await Refresh();
        });
        submit.IsDefault = true;
        login.Children.Add(submit);
        var bar = new StackPanel { Orientation = Orientation.Horizontal };
        bar.Children.Add(ActionButton("刷新", Refresh));
        bar.Children.Add(ActionButton("退出登录", async () => {
            try { await client.Logout(); } finally { Reset(); }
        }));
        AddUpdates(bar);
        DockPanel.SetDock(bar, Dock.Top);
        library.Children.Add(bar);
        library.Children.Add(list);
        library.Children.Add(article);
        list.SelectionChanged += async (_, _) => {
            if (list.SelectedItem is Row row) await Run(async () => {
                var text = await client.Open(row.Entries.Id);
                article.Text = row.Entries.Title + "\n\n" + text;
                article.ScrollToHome();
                var index = list.SelectedIndex;
                list.Items[index] = row with { Read = true };
            });
        };
        Loaded += async (_, _) => await Run(async () => {
            if (await client.Restore()) {
                if (updates.Site == null) address.Text = client.Origin;
                await Refresh();
            }
        });
    }
}
