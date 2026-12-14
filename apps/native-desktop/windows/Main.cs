using System;
using System.IO;
using System.Net;
using System.Net.Http;
using System.Threading.Tasks;
using System.Windows;
using System.Windows.Controls;
using System.Windows.Media;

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

    [STAThread]
    static void Main()
    {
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
        list.Items.Clear();
        foreach (var row in rows) list.Items.Add(row);
        if (rows.Length == 0) article.Text = "暂无文章";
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
        login.Children.Add(new Label { Content = "HTTPS 服务地址" });
        login.Children.Add(address);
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
        bar.Children.Add(ActionButton("退出", async () => {
            try { await client.Logout(); } finally { Reset(); }
        }));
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
            if (await client.Restore()) { address.Text = client.Origin; await Refresh(); }
        });
    }
}
